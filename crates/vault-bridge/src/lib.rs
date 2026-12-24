//! The wallet core and the prover, as a native shell calls them.
//!
//! In a browser the web app reaches this same Rust as wasm in two workers,
//! and the worker holds the unlocked account in its own memory. A native
//! shell has no worker, so the account lives here instead, behind a mutex,
//! and is dropped on `lock` exactly as terminating the worker drops it.
//!
//! Nothing here knows which shell is calling. Tauri, or anything else, is a
//! thin layer of commands over these methods: it decodes arguments, hands
//! progress along, and turns [`BridgeError`] into whatever its own IPC
//! carries. Keeping that layer outside this crate means an Android or iOS
//! shell that is not Tauri can use the same bridge unchanged.
//!
//! Byte arguments arrive and leave as base64, which is what the shells'
//! JSON IPC carries cheaply; see the web app's `backend/native/bridge.ts`
//! for the other side of that decision.

pub mod envelope;
pub mod wallet_store;

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine as _;
use neptune_consensus::consensus_rule_set::ConsensusRuleSet;
use neptune_primitives::network::Network;
use serde::Serialize;
use serde_json::Value;
pub use vault_core::account::WatchAccess;
use vault_core::{account, amount, chain, kdf, scan, send};

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

/// A failure, with the name the web app matches on.
///
/// The app tells a wrong password from a broken file, and a call cut off by
/// locking from a call that failed, so the name travels with the message and
/// the client turns it back into the class it already catches.
#[derive(Debug, Clone, Serialize)]
pub struct BridgeError {
    pub name: String,
    pub message: String,
}

impl BridgeError {
    fn new(name: &str, message: impl Into<String>) -> Self {
        Self {
            name: name.to_string(),
            message: message.into(),
        }
    }

    fn plain(message: impl Into<String>) -> Self {
        Self::new("Error", message)
    }

    fn locked() -> Self {
        Self::new("WalletLockedError", "The wallet is locked.")
    }
}

impl std::fmt::Display for BridgeError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for BridgeError {}

impl From<anyhow::Error> for BridgeError {
    fn from(e: anyhow::Error) -> Self {
        Self::plain(format!("{e:#}"))
    }
}

pub type Result<T> = std::result::Result<T, BridgeError>;

fn decoding(what: &str, e: impl std::fmt::Display) -> BridgeError {
    BridgeError::plain(format!("cannot decode {what}: {e}"))
}

fn encoding(e: impl std::fmt::Display) -> BridgeError {
    BridgeError::plain(format!("cannot encode the result: {e}"))
}

fn parse_network(network: &str) -> Result<Network> {
    network
        .parse()
        .map_err(|_| BridgeError::plain(format!("unknown network: {network}")))
}

/// `Vault::watch_access`, once the phrase is at hand.
fn watch_access_of(phrase: &[String], network: &str, kind: &str, index: u64) -> Result<WatchAccess> {
    let network = parse_network(network)?;
    let kind = account::KeyKind::parse(kind)?;
    let mut account = account::Account::from_phrase(phrase, network)?;
    account.watch_access(kind, index).map_err(Into::into)
}

fn from_value<T: serde::de::DeserializeOwned>(what: &str, value: Value) -> Result<T> {
    serde_json::from_value(value).map_err(|e| decoding(what, e))
}

fn to_value<T: Serialize>(value: &T) -> Result<Value> {
    serde_json::to_value(value).map_err(encoding)
}

/// A JSON-RPC response as the node sends it; only `result` matters here.
#[derive(serde::Deserialize)]
struct Envelope<T> {
    result: T,
}

fn result_of<T: serde::de::DeserializeOwned>(what: &str, text: &str) -> Result<T> {
    serde_json::from_str::<Envelope<T>>(text)
        .map(|e| e.result)
        .map_err(|e| decoding(what, e))
}

// ---------------------------------------------------------------------------
// Stateless calls
// ---------------------------------------------------------------------------

/// Version of the wallet core, for the diagnostics screen.
pub fn core_version() -> String {
    vault_core::version().to_string()
}

/// The claim version the rules require at a height (5 before the fork, 8 after).
pub fn claim_version(network: &str, block_height: u64) -> Result<u32> {
    let network = parse_network(network)?;
    let rule_set = ConsensusRuleSet::infer_from(network, block_height.into());
    Ok(vault_prover::claim_version(rule_set))
}

/// A fresh 18-word seed phrase.
pub fn generate_phrase() -> Vec<String> {
    account::Account::generate_phrase()
}

/// Argon2id key derivation for the seed envelope. Returns 32 bytes.
pub fn derive_key(
    password: &[u8],
    salt: &[u8],
    m_kib: u32,
    t_cost: u32,
    p_cost: u32,
) -> Result<Vec<u8>> {
    kdf::derive_key(password, salt, m_kib, t_cost, p_cost)
        .map(|key| key.to_vec())
        .map_err(Into::into)
}

/// Parse an amount typed by a person into nau.
pub fn parse_amount(text: &str) -> Result<String> {
    amount::parse(text).map(amount::to_nau_string).map_err(Into::into)
}

/// Format an amount in nau for display.
pub fn format_amount(nau: &str) -> Result<String> {
    amount::from_nau_string(nau).map(amount::format).map_err(Into::into)
}

/// Whether `encoded` is a valid receiving address for `network`.
pub fn is_valid_address(encoded: &str, network: &str) -> Result<bool> {
    let network = parse_network(network)?;
    Ok(send::is_payable(encoded, network))
}

/// Why `words` cannot be a seed phrase, in plain words, or none when they can.
pub fn phrase_problem(words: &[String]) -> Option<String> {
    account::phrase_problem(words)
}

/// Cut a phrase into parts, any `need` of which give it back.
pub fn split_phrase(words: &[String], need: usize, of: usize) -> Result<Value> {
    to_value(&vault_core::recovery::split(words, need, of)?)
}

/// The phrase that parts from `split_phrase` give back.
pub fn join_parts(parts: Value) -> Result<Vec<String>> {
    let parts: Vec<vault_core::recovery::Part> = from_value("the parts", parts)?;
    vault_core::recovery::join(&parts).map_err(Into::into)
}

/// A second wallet beside the open one, for the length of one question: a
/// cheque's, whose seed phrase is the cheque. It opens no store.
pub fn guest(words: &[String], network: &str) -> Result<Vault> {
    let vault = Vault::new();
    vault.unlock(words, network)?;
    Ok(vault)
}

/// Verify the newest block's proof, and with it the chain. `tip_response` is the raw text of `chain_tip`.
pub fn check_chain(tip_response: &str, network: &str, now_ms: u64) -> Result<Value> {
    let network = parse_network(network)?;
    let block = result_of::<neptune_rpc_api::model::message::TipResponse>("the block", tip_response)?.block;
    to_value(&vault_core::chainproof::check(network, block, now_ms)?)
}

/// What a node's index is asked for to find the claims of a name, as JSON text.
pub fn name_flags(name: &str) -> Result<String> {
    serde_json::to_string(&[vault_core::names::flag(name)?]).map_err(encoding)
}

/// The first claim of `name` in a `wallet_getBlocks` answer, or null.
pub fn find_name(blocks_response: &str, name: &str, network: &str, expectation: Value) -> Result<Value> {
    let network = parse_network(network)?;
    let expectation: chain::Expectation = from_value("the expectation", expectation)?;
    let blocks = result_of::<neptune_rpc_api::model::message::GetBlocksResponse>("blocks", blocks_response)?.blocks;
    to_value(&vault_core::names::find(blocks, name, network, &expectation)?)
}

/// What a node's index is asked for to find a vault with an heir, as JSON text.
pub fn vault_flags(code: &str) -> Result<String> {
    let code = send::VaultCode::parse(code)?;
    serde_json::to_string(&[code.coin().flag()]).map_err(encoding)
}

/// The vault's coin in a `wallet_getBlocks` answer.
pub fn vault_scan(code: &str, blocks_response: &str, expectation: Value) -> Result<Value> {
    let code = send::VaultCode::parse(code)?;
    let expectation: chain::Expectation = from_value("the expectation", expectation)?;
    let blocks = result_of::<neptune_rpc_api::model::message::GetBlocksResponse>("blocks", blocks_response)?.blocks;
    to_value(&vault_core::heir::scan_blocks(&code.coin(), blocks, &expectation)?)
}

/// Mock ProofCollection for mock-proof networks (regtest), bincode.
pub fn mock_proof_collection(witness: &[u8]) -> Result<Vec<u8>> {
    send::mock_proof_collection(witness).map_err(Into::into)
}

/// Combine a kernel and a proof collection into the transaction to submit.
pub fn assemble_submission(kernel: &[u8], proof_collection: &[u8]) -> Result<Value> {
    let request = send::assemble_submission(kernel, proof_collection)?;
    to_value(&request)
}

/// The text of the QR code in a greyscale camera frame or picture, or none.
/// A panic in the reader counts as no code: one odd frame must not take the
/// app down, or leave the page waiting for an answer that never comes.
pub fn read_qr(luma: Vec<u8>, width: u32, height: u32) -> Option<String> {
    std::panic::catch_unwind(move || vault_qr::read_luma(luma, width, height)).unwrap_or(None)
}

// ---------------------------------------------------------------------------
// The unlocked account
// ---------------------------------------------------------------------------

/// What `build_send` gives back: bytes for the prover and the assembler, and
/// the summary for the pending record.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SendPlan {
    /// bincode `PrimitiveWitness`, base64.
    pub witness: String,
    /// bincode `TransactionKernel`, base64.
    pub kernel: String,
    pub summary: Value,
}

/// The seed phrase's wrapping of the content key, when asked for. An unlock
/// never fails for want of it: the next unlock makes it again.
fn spare_seed_unlock(wanted: bool, phrase: &[String], content_key: &[u8]) -> Option<envelope::SeedUnlock> {
    if !wanted {
        return None;
    }
    envelope::seal_seed_unlock(phrase, content_key).ok()
}

/// The wallet as the shell holds it: an account, or none while locked, and
/// the engine's store of its data.
///
/// Two locks, taken in one order only: the store's, then the account's.
/// Only a ledger operation that needs the wallet's keys holds both.
pub struct Vault {
    account: Mutex<Option<account::Account>>,
    store: Mutex<wallet_store::WalletStore>,
}

impl Default for Vault {
    /// A vault whose store keeps nothing past the process: for tests.
    fn default() -> Self {
        Self::with_persist(Box::new(vault_core::store::MemoryPersist::default()))
    }
}

impl Vault {
    pub fn new() -> Self {
        Self::default()
    }

    /// A vault whose store keeps its logs as files under `dir`.
    pub fn with_store_dir(dir: std::path::PathBuf) -> Result<Self> {
        Ok(Self::with_persist(Box::new(wallet_store::FilePersist::new(dir)?)))
    }

    fn with_persist(persist: Box<dyn vault_core::store::Persist + Send>) -> Self {
        Self { account: Mutex::new(None), store: Mutex::new(wallet_store::WalletStore::new(persist)) }
    }

    fn store(&self) -> Result<std::sync::MutexGuard<'_, wallet_store::WalletStore>> {
        self.store.lock().map_err(|_| BridgeError::plain("the store is unusable after an earlier failure"))
    }

    /// Keep the content key of the wallet now unlocked, for its sealed log.
    fn keep(&self, content_key: Option<zeroize::Zeroizing<Vec<u8>>>) -> Result<()> {
        self.store()?.keep(content_key);
        Ok(())
    }

    /// Run `f` against the unlocked account, or fail because there is none.
    fn with<T>(&self, f: impl FnOnce(&mut account::Account) -> Result<T>) -> Result<T> {
        let mut guard = self.account.lock().map_err(|_| BridgeError::locked())?;
        match guard.as_mut() {
            None => Err(BridgeError::locked()),
            Some(account) => f(account),
        }
    }

    /// Load an account from its phrase, replacing any already unlocked. Its
    /// data stays closed: that needs the content key, which comes with
    /// `unlock_with_content_key` or out of the envelope.
    pub fn unlock(&self, words: &[String], network: &str) -> Result<()> {
        let network = parse_network(network)?;
        let account = account::Account::from_phrase(words, network)?;
        let mut guard = self.account.lock().map_err(|_| BridgeError::locked())?;
        *guard = Some(account);
        drop(guard);
        self.keep(None)
    }

    /// The same, with the content key a new wallet's envelope was just sealed
    /// under, so that its data can be opened too.
    pub fn unlock_with_content_key(&self, words: &[String], network: &str, content_key: Vec<u8>) -> Result<()> {
        self.unlock(words, network)?;
        self.keep(Some(zeroize::Zeroizing::new(content_key)))
    }

    /// Open the envelope and load the account, so the phrase is never
    /// handed out. The expensive Argon2id step happens here. With
    /// `seed_unlock`, also wraps the content key under the seed phrase and
    /// answers that: only here are the two at hand together.
    pub fn unlock_envelope(
        &self,
        env: &envelope::SeedEnvelope,
        password: &str,
        network: &str,
        seed_unlock: bool,
    ) -> Result<Option<envelope::SeedUnlock>> {
        let content = envelope::content_key(env, password)?;
        let phrase = envelope::phrase_from_content_key(env, &content)?;
        let made = spare_seed_unlock(seed_unlock, &phrase, &content);
        self.unlock(&phrase, network)?;
        self.keep(Some(content))?;
        Ok(made)
    }

    /// The same through a secret (a passkey's, or the seed phrase's), which
    /// unwraps the content key directly and so skips Argon2id.
    pub fn unlock_envelope_with_secret(
        &self,
        env: &envelope::SeedEnvelope,
        wrapped: &envelope::SealedBox,
        secret: &[u8],
        network: &str,
        seed_unlock: bool,
    ) -> Result<Option<envelope::SeedUnlock>> {
        envelope::assert_envelope(env)?;
        let content = envelope::content_key_from_secret(wrapped, secret)?;
        let phrase = envelope::phrase_from_content_key(env, &content)?;
        let made = spare_seed_unlock(seed_unlock, &phrase, &content);
        self.unlock(&phrase, network)?;
        self.keep(Some(content))?;
        Ok(made)
    }

    /// Check the password and, when `want_phrase`, give the words back for
    /// showing. The one place the phrase leaves this crate, and only
    /// because a person asked to read it off the screen.
    pub fn open_envelope(
        &self,
        env: &envelope::SeedEnvelope,
        password: &str,
        want_phrase: bool,
    ) -> Result<Option<Vec<String>>> {
        let content = envelope::content_key(env, password)?;
        if !want_phrase {
            return Ok(None);
        }
        envelope::phrase_from_content_key(env, &content).map(Some)
    }

    /// Which of `candidates` holds the same seed phrase as `env`, by its id.
    /// Nothing is loaded, so a wallet already unlocked stays as it is.
    pub fn envelope_twin(
        &self,
        env: &envelope::SeedEnvelope,
        password: &str,
        candidates: &[envelope::TwinCandidate],
    ) -> Result<Option<String>> {
        let phrase = zeroize::Zeroizing::new(envelope::open_seed(env, password)?);
        Ok(candidates.iter().find(|c| envelope::seed_unlock_matches(&c.seed_unlock, &phrase)).map(|c| c.id.clone()))
    }

    /// The viewing key and receiver preimage of one address, for watching it
    /// from another wallet. Opened from the envelope with the password every
    /// time, as the phrase is for showing: an unlocked wallet does not hand
    /// them out.
    pub fn watch_access(
        &self,
        env: &envelope::SeedEnvelope,
        password: &str,
        network: &str,
        kind: &str,
        index: u64,
    ) -> Result<WatchAccess> {
        let phrase = zeroize::Zeroizing::new(envelope::open_seed(env, password)?);
        watch_access_of(&phrase, network, kind, index)
    }

    /// Drop the account, and the seed with it, and close its data.
    pub fn lock(&self) -> Result<()> {
        let mut guard = self.account.lock().map_err(|_| BridgeError::locked())?;
        *guard = None;
        drop(guard);
        self.keep(None)
    }

    // The engine's store: the same operations the browser's worker offers.

    pub fn store_open(&self, wallet_id: &str) -> Result<Vec<String>> {
        self.store()?.open(wallet_id)
    }

    pub fn store_migrate(&self, wallet_id: &str, parts: Vec<String>, dump: Value) -> Result<()> {
        self.store()?.migrate(wallet_id, parts, dump)
    }

    pub fn store_rebuild(&self, wallet_id: &str, dump: Value) -> Result<()> {
        self.store()?.rebuild(wallet_id, dump)
    }

    /// When the wallet's log will not open: set it aside and carry on from
    /// what could still be read. Answers how many entries could not be.
    pub fn store_set_aside(&self, wallet_id: &str, dump: Value, now: u64) -> Result<u32> {
        self.store()?.set_aside(wallet_id, dump, now)
    }

    pub fn store_read(&self, wallet_id: &str, part: &str) -> Result<Vec<Value>> {
        self.store()?.read(wallet_id, part)
    }

    pub fn store_commit(&self, wallet_id: &str, changes: Value) -> Result<()> {
        self.store()?.commit(wallet_id, changes)
    }

    pub fn store_remove(&self, wallet_id: &str) -> Result<()> {
        self.store()?.remove(wallet_id)
    }

    /// One ledger operation. The store's lock, then the account's when the
    /// operation needs the wallet's keys: the only place both are held.
    pub fn ledger(&self, wallet_id: &str, op: Value) -> Result<Value> {
        let needs_keys = serde_json::from_value::<vault_core::ledger::op::Op>(op.clone())
            .map(|o| o.needs_keys())
            .unwrap_or(false);
        let mut store = self.store()?;
        if needs_keys {
            let mut account = self.account.lock().map_err(|_| BridgeError::locked())?;
            let keys = account.as_mut().ok_or_else(|| BridgeError::plain("wallet is locked"))?;
            store.ledger(wallet_id, op, Some(keys))
        } else {
            store.ledger(wallet_id, op, None)
        }
    }

    pub fn is_unlocked(&self) -> bool {
        self.account
            .lock()
            .map(|guard| guard.is_some())
            .unwrap_or(false)
    }

    /// bech32m receiving address of the nth key of `kind`.
    pub fn address(&self, kind: &str, index: u64) -> Result<String> {
        let kind = account::KeyKind::parse(kind)?;
        self.with(|account| account.address(kind, index).map_err(Into::into))
    }

    /// The announcement flags of this wallet's keys up to the lookahead, as
    /// the JSON text of the index request. Text, because the identifiers are
    /// 64-bit values a JavaScript number cannot hold.
    pub fn announcement_flags(&self, next_key_indices: Value) -> Result<String> {
        let next_key_indices = from_value("next key indices", next_key_indices)?;
        self.with(|account| {
            let flags = scan::announcement_flags(account, &next_key_indices, account::SCAN_LOOKAHEAD);
            serde_json::to_string(&flags).map_err(encoding)
        })
    }

    /// The absolute index sets of these coins, as the JSON text of the index
    /// request. Text for the same reason.
    pub fn absolute_index_sets(&self, unspent: Value) -> Result<String> {
        let unspent: Vec<scan::StoredUtxo> = from_value("unspent utxos", unspent)?;
        serde_json::to_string(&scan::absolute_index_sets(&unspent)).map_err(encoding)
    }

    /// Scan a batch of blocks. `blocks_response` is the node's raw JSON-RPC
    /// response text for `wallet_getBlocks`, kept as text so that its u64 and
    /// u128 values are not rounded on the way here.
    pub fn scan_blocks(
        &self,
        blocks_response: &str,
        unspent: Value,
        next_key_indices: Value,
        expectation: Value,
    ) -> Result<Value> {
        let expectation: chain::Expectation = from_value("the expectation", expectation)?;
        let blocks = result_of::<neptune_rpc_api::model::message::GetBlocksResponse>(
            "blocks",
            blocks_response,
        )?
        .blocks;
        let unspent = from_value("unspent utxos", unspent)?;
        let next_key_indices = from_value("next key indices", next_key_indices)?;
        self.with(|account| {
            let result =
                scan::scan_blocks(account, blocks, unspent, next_key_indices, account::SCAN_LOOKAHEAD, &expectation)?;
            to_value(&result)
        })
    }

    /// Scan one unmined transaction. `kernel_response` is the node's raw
    /// JSON-RPC response text for `mempool_getTransactionKernel`; empty when
    /// the node no longer has the transaction.
    pub fn scan_mempool_kernel(
        &self,
        kernel_response: &str,
        unspent: Value,
        next_key_indices: Value,
        tip_height: u64,
    ) -> Result<Value> {
        let kernel = result_of::<neptune_rpc_api::model::message::GetTransactionKernelResponse>(
            "the mempool kernel",
            kernel_response,
        )?
        .kernel;
        let Some(kernel) = kernel else {
            return to_value(&scan::MempoolScan::default());
        };
        let kernel: neptune_consensus::transaction::transaction_kernel::TransactionKernel =
            kernel.into();
        let unspent: Vec<scan::StoredUtxo> = from_value("unspent utxos", unspent)?;
        let next_key_indices = from_value("next key indices", next_key_indices)?;
        self.with(|account| {
            let result =
                scan::scan_mempool_kernel(account, &kernel, &unspent, next_key_indices, account::SCAN_LOOKAHEAD, tip_height);
            to_value(&result)
        })
    }

    /// Choose inputs for a send.
    pub fn plan_inputs(&self, unspent: Value, request: Value, now_ms: u64) -> Result<Value> {
        let unspent: Vec<scan::StoredUtxo> = from_value("unspent utxos", unspent)?;
        let request: send::SendRequest = from_value("the send request", request)?;
        let plan = send::plan_inputs(&unspent, &request, now_ms)?;
        to_value(&plan)
    }

    /// Build the witness for a send. `snapshot_response` is the node's raw
    /// response text for `wallet_restoreMembershipProof`, `tip_header_response`
    /// the raw text for `chain_tipHeader`.
    pub fn build_send(
        &self,
        inputs: Value,
        snapshot_response: &str,
        tip_header_response: &str,
        request: Value,
        now_ms: u64,
    ) -> Result<SendPlan> {
        let inputs: Vec<scan::StoredUtxo> = from_value("the inputs", inputs)?;
        let snapshot =
            result_of::<neptune_rpc_api::model::message::RestoreMembershipProofResponse>(
                "the membership proof snapshot",
                snapshot_response,
            )?
            .snapshot;
        let tip_header = result_of::<neptune_rpc_api::model::message::TipHeaderResponse>(
            "the tip header",
            tip_header_response,
        )?
        .header;
        let request: send::SendRequest = from_value("the send request", request)?;
        self.with(|account| {
            let plan =
                send::build_send(account, &inputs, snapshot, tip_header, &request, now_ms)?;
            Ok(SendPlan {
                witness: BASE64.encode(&plan.witness),
                kernel: BASE64.encode(&plan.kernel),
                summary: to_value(&plan.summary)?,
            })
        })
    }

    /// A new key of this wallet's for a shared vault, for the others.
    pub fn shared_key(&self) -> Result<String> {
        self.with(|account| Ok(vault_core::shared::Member::new(account)))
    }

    /// The code of a new shared vault of these members, of whom `need` must agree.
    pub fn shared_new(&self, need: usize, amount_nau: &str, height: u64, keys: &[String]) -> Result<String> {
        let amount = amount::from_nau_string(amount_nau)?;
        self.with(|account| Ok(vault_core::shared::Vault::new(account.network(), need, amount, height, keys)?.to_string()))
    }

    /// What a shared vault's code or an approval says.
    pub fn shared_show(&self, text: &str) -> Result<Value> {
        self.with(|account| to_value(&vault_core::shared::show(text, account)?))
    }

    /// An approval of paying a vault's money to `to`, that nobody has signed yet.
    pub fn shared_spend(&self, vault: &str, to: &str, fee_nau: &str) -> Result<String> {
        let fee = amount::from_nau_string(fee_nau)?;
        Ok(vault_core::shared::Spend::new(vault_core::shared::Vault::parse(vault)?, to, fee)?.to_string())
    }

    /// Which one-time key signs this approval, passing over those in `used`.
    pub fn shared_choose(&self, approval: &str, used: &[u64]) -> Result<u64> {
        let spend = vault_core::shared::Spend::parse(approval)?;
        self.with(|account| spend.choose(account, used).map_err(Into::into))
    }

    /// The approval with this wallet's signature, by its one-time key number `one`.
    pub fn shared_approve(&self, approval: &str, one: u64) -> Result<String> {
        let spend = vault_core::shared::Spend::parse(approval)?;
        self.with(|account| Ok(spend.approve(account, one)?.to_string()))
    }

    /// Make up a vault with an heir. Nothing is paid yet.
    pub fn vault_new(&self, date_ms: u64, amount_nau: &str, height: u64) -> Result<Value> {
        let amount = amount::from_nau_string(amount_nau)?;
        self.with(|account| to_value(&vault_core::heir::new_vault(account, date_ms, amount, height)?))
    }

    /// The same for a vault with an heir, by either of its codes.
    pub fn vault_build_send(
        &self,
        code: &str,
        inputs: Value,
        snapshot_response: &str,
        tip_header_response: &str,
        request: Value,
        now_ms: u64,
    ) -> Result<SendPlan> {
        let code = send::VaultCode::parse(code)?;
        let inputs: Vec<scan::StoredUtxo> = from_value("the inputs", inputs)?;
        let snapshot =
            result_of::<neptune_rpc_api::model::message::RestoreMembershipProofResponse>(
                "the membership proof snapshot",
                snapshot_response,
            )?
            .snapshot;
        let tip_header = result_of::<neptune_rpc_api::model::message::TipHeaderResponse>(
            "the tip header",
            tip_header_response,
        )?
        .header;
        let request: send::SendRequest = from_value("the send request", request)?;
        self.with(|account| {
            let plan =
                send::build_vault_send(account, &code, &inputs, snapshot, tip_header, &request, now_ms)?;
            Ok(SendPlan {
                witness: BASE64.encode(&plan.witness),
                kernel: BASE64.encode(&plan.kernel),
                summary: to_value(&plan.summary)?,
            })
        })
    }
}

// ---------------------------------------------------------------------------
// Proving
// ---------------------------------------------------------------------------

/// What proving reports, in the shape the web app already folds into a bar.
#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ProveEvent {
    /// Sent once, before the first sub-proof.
    Ready { total: usize, threads: usize },
    #[serde(rename_all = "camelCase")]
    Started {
        name: String,
        index: usize,
        total: usize,
    },
    #[serde(rename_all = "camelCase")]
    Finished {
        name: String,
        index: usize,
        total: usize,
        millis: f64,
        memory_bytes: u64,
    },
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProveOutcome {
    /// bincode `ProofCollection`, base64.
    pub proof_collection: String,
    pub memory_bytes: u64,
    pub threads: usize,
}

/// The app's memory in use now, in bytes: its resident set on Android and
/// Linux, its working set on Windows, the RAM the system counts against it.
/// None where it is not measured yet (macOS and iOS), and the page then
/// leaves the figure out rather than show nothing as zero.
pub fn resident_bytes() -> Option<u64> {
    resident::bytes()
}

#[cfg(any(target_os = "linux", target_os = "android"))]
mod resident {
    /// VmRSS in the kernel's own account of this process, kept in kB.
    pub fn bytes() -> Option<u64> {
        let status = std::fs::read_to_string("/proc/self/status").ok()?;
        let line = status.lines().find(|line| line.starts_with("VmRSS:"))?;
        let kb: u64 = line.split_whitespace().nth(1)?.parse().ok()?;
        Some(kb * 1024)
    }
}

#[cfg(windows)]
mod resident {
    use std::ffi::c_void;

    /// PROCESS_MEMORY_COUNTERS, laid out as psapi.h has it.
    #[repr(C)]
    #[derive(Default)]
    struct Counters {
        cb: u32,
        page_fault_count: u32,
        peak_working_set_size: usize,
        working_set_size: usize,
        quota_peak_paged_pool_usage: usize,
        quota_paged_pool_usage: usize,
        quota_peak_non_paged_pool_usage: usize,
        quota_non_paged_pool_usage: usize,
        pagefile_usage: usize,
        peak_pagefile_usage: usize,
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn GetCurrentProcess() -> *mut c_void;
        fn K32GetProcessMemoryInfo(process: *mut c_void, counters: *mut Counters, size: u32) -> i32;
    }

    pub fn bytes() -> Option<u64> {
        let size = std::mem::size_of::<Counters>() as u32;
        let mut counters = Counters { cb: size, ..Counters::default() };
        // SAFETY: GetCurrentProcess gives a pseudo-handle that needs no
        // closing, and the call writes at most `size` bytes into `counters`,
        // which has the layout the API defines.
        let ok = unsafe { K32GetProcessMemoryInfo(GetCurrentProcess(), &mut counters, size) };
        (ok != 0).then_some(counters.working_set_size as u64)
    }
}

#[cfg(not(any(target_os = "linux", target_os = "android", windows)))]
mod resident {
    pub fn bytes() -> Option<u64> {
        None
    }
}

/// The most memory the app held while a proof ran, sampled every 20 ms by a
/// thread of its own. The prover's big tables come and go between
/// sub-proofs, and the peak is what decides whether a phone can finish a
/// send. It counts the whole app, so it is what the system sees.
struct PeakMemory {
    peak: Arc<AtomicU64>,
    stop: Arc<AtomicBool>,
    sampler: Option<std::thread::JoinHandle<()>>,
}

impl PeakMemory {
    fn start() -> Self {
        let now = resident_bytes();
        let peak = Arc::new(AtomicU64::new(now.unwrap_or(0)));
        let stop = Arc::new(AtomicBool::new(false));
        // Where nothing can be read, nothing is sampled, and the peak stays 0.
        let sampler = now.map(|_| {
            let (peak, stop) = (peak.clone(), stop.clone());
            std::thread::spawn(move || {
                while !stop.load(Ordering::Relaxed) {
                    if let Some(bytes) = resident_bytes() {
                        peak.fetch_max(bytes, Ordering::Relaxed);
                    }
                    std::thread::sleep(Duration::from_millis(20));
                }
            })
        });
        Self { peak, stop, sampler }
    }

    /// The highest so far; 0 where memory is not measured.
    fn peak(&self) -> u64 {
        self.peak.load(Ordering::Relaxed)
    }

    /// Stops sampling, and gives the highest seen, the last moment included.
    fn finish(mut self) -> u64 {
        self.stop_sampling();
        if let Some(bytes) = resident_bytes() {
            self.peak.fetch_max(bytes, Ordering::Relaxed);
        }
        self.peak()
    }

    fn stop_sampling(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        if let Some(sampler) = self.sampler.take() {
            let _ = sampler.join();
        }
    }
}

impl Drop for PeakMemory {
    fn drop(&mut self) {
        self.stop_sampling();
    }
}

/// Whether the prover keeps the low-degree-extended trace in memory. Keeping
/// it saves about a fifth of the time and costs several times the memory:
/// 3.4 GB at the peak instead of 0.8 GB for the benchmark's test transaction
/// on a desktop; on a Galaxy S24 a Mainnet send peaked at 1.8 GB keeping it
/// (Triton VM 8) and 1.0 GB without (Triton VM 9). A phone shares its memory
/// with everything else it runs, so it recomputes.
#[cfg(target_os = "android")]
const LDE_TRACE: vault_prover::LdeTrace = vault_prover::LdeTrace::NoCache;
#[cfg(not(target_os = "android"))]
const LDE_TRACE: vault_prover::LdeTrace = vault_prover::LdeTrace::Cache;

/// Proving, and the one flag that stops it.
#[derive(Default)]
pub struct Prover {
    cancelled: AtomicBool,
}

impl Prover {
    pub fn new() -> Self {
        Self::default()
    }

    /// How many threads to use when the caller asks for none in particular.
    pub fn default_threads() -> usize {
        num_cpus::get()
    }

    /// Ask the running proof to stop.
    ///
    /// The proof itself cannot be interrupted part-way: triton-vm reports
    /// progress but takes no say in whether to continue, so a cancelled run
    /// finishes its current sub-proof and is then abandoned, and its result
    /// discarded. The web client settles its own promise at once, so nothing
    /// on that side waits for this. Giving `prove_proof_collection` a
    /// "should I continue" callback would let the work stop at the next
    /// sub-proof boundary instead, and is the right follow-up.
    pub fn cancel(&self) {
        self.cancelled.store(true, Ordering::SeqCst);
    }

    /// Prove a ProofCollection for a bincode `PrimitiveWitness`.
    ///
    /// The rule set, and so the claim version, follows from the network and
    /// the height the transaction will be confirmed against. `progress` is
    /// called before and after every sub-proof.
    pub fn prove(
        &self,
        witness: &[u8],
        network: &str,
        block_height: u64,
        threads: usize,
        progress: &mut (dyn FnMut(ProveEvent) + Send),
    ) -> Result<ProveOutcome> {
        self.cancelled.store(false, Ordering::SeqCst);

        let witness: neptune_consensus::transaction::primitive_witness::PrimitiveWitness =
            bincode::deserialize(witness).map_err(|e| decoding("the witness", e))?;
        let network = parse_network(network)?;
        let rule_set = ConsensusRuleSet::infer_from(network, block_height.into());

        let threads = if threads == 0 {
            Self::default_threads()
        } else {
            threads
        };
        let total = vault_prover::num_sub_proofs(&witness);
        progress(ProveEvent::Ready { total, threads });

        let memory = PeakMemory::start();
        let mut report = |event: vault_prover::ProgressEvent| match event {
            vault_prover::ProgressEvent::Started { name, index, total } => {
                progress(ProveEvent::Started { name, index, total })
            }
            vault_prover::ProgressEvent::Finished {
                name,
                index,
                total,
                millis,
                ..
            } => progress(ProveEvent::Finished {
                name,
                index,
                total,
                millis,
                memory_bytes: memory.peak(),
            }),
        };

        // A pool of exactly the requested size, so asking for fewer threads
        // means fewer, rather than however many rayon chose the first time.
        // Large stacks: proving a ProofCollection recurses deeply, and the
        // desktop wallet, proving the same with the same Triton VM, needs
        // 32 MiB threads (its RUST_MIN_STACK). Only address space is
        // reserved; memory is used as far as the stack actually grows.
        let pool = rayon::ThreadPoolBuilder::new()
            .num_threads(threads)
            .stack_size(32 * 1024 * 1024)
            .build()
            .map_err(|e| BridgeError::plain(format!("cannot start {threads} threads: {e}")))?;

        let collection = pool.install(|| {
            vault_prover::prove_proof_collection(
                &witness,
                rule_set,
                LDE_TRACE,
                false,
                &mut report,
            )
        })?;
        let memory_bytes = memory.finish();

        if self.cancelled.swap(false, Ordering::SeqCst) {
            return Err(BridgeError::new(
                "ProofCancelledError",
                "The proof was cancelled.",
            ));
        }

        let bytes = bincode::serialize(&collection)
            .map_err(|e| BridgeError::plain(format!("cannot encode the proof collection: {e}")))?;
        Ok(ProveOutcome {
            proof_collection: BASE64.encode(&bytes),
            memory_bytes,
            threads,
        })
    }
}

/// Decode a base64 argument.
pub fn decode_bytes(what: &str, text: &str) -> Result<Vec<u8>> {
    BASE64.decode(text).map_err(|e| decoding(what, e))
}

/// Encode bytes for the return trip.
pub fn encode_bytes(bytes: &[u8]) -> String {
    BASE64.encode(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The state machine the whole native backend rests on: an account is
    /// there after unlocking, gone after locking, and asking while locked
    /// fails by the name the web app matches on.
    #[test]
    fn locking_drops_the_account() {
        let vault = Vault::new();
        assert!(!vault.is_unlocked());
        assert_eq!(
            vault.address("generation", 0).unwrap_err().name,
            "WalletLockedError"
        );

        let phrase = generate_phrase();
        vault.unlock(&phrase, "main").unwrap();
        assert!(vault.is_unlocked());

        let address = vault.address("generation", 0).unwrap();
        assert!(is_valid_address(&address, "main").unwrap());

        vault.lock().unwrap();
        assert!(!vault.is_unlocked());
        assert_eq!(
            vault.address("generation", 0).unwrap_err().name,
            "WalletLockedError"
        );
    }

    #[test]
    fn unlocking_again_replaces_the_account() {
        let vault = Vault::new();
        vault.unlock(&generate_phrase(), "main").unwrap();
        let first = vault.address("generation", 0).unwrap();
        vault.unlock(&generate_phrase(), "main").unwrap();
        assert_ne!(first, vault.address("generation", 0).unwrap());
    }

    /// The keys come from the phrase alone, and are the unlocked wallet's.
    #[test]
    fn watch_access_is_that_of_the_phrase() {
        let phrase = generate_phrase();
        let vault = Vault::new();
        vault.unlock(&phrase, "main").unwrap();

        let viewing = watch_access_of(&phrase, "main", "viewing", 0).unwrap();
        assert_eq!(viewing.viewing_key, vault.address("viewing", 0).unwrap());
        let standard = watch_access_of(&phrase, "main", "generation", 0).unwrap();
        assert!(standard.viewing_key.starts_with("nolgavk"));
        assert_ne!(standard.receiver_preimage, viewing.receiver_preimage);

        assert_ne!(watch_access_of(&generate_phrase(), "main", "viewing", 0).unwrap(), viewing);
        assert!(watch_access_of(&phrase, "main", "symmetric", 0).is_err());
        assert!(watch_access_of(&phrase, "narnia", "viewing", 0).is_err());
    }

    #[test]
    fn amounts_survive_the_round_trip() {
        let nau = parse_amount("1.25").unwrap();
        assert_eq!(format_amount(&nau).unwrap(), "1.25");
        assert!(parse_amount("not an amount").is_err());
    }

    #[test]
    fn a_bad_phrase_is_explained() {
        assert!(phrase_problem(&["fish".to_string()]).is_some());
        assert!(phrase_problem(&generate_phrase()).is_none());
    }

    /// Where memory is measured, a proof's peak counts what it allocated,
    /// even when that is freed again before the proof ends.
    #[test]
    #[cfg(any(target_os = "linux", target_os = "android", windows))]
    fn the_peak_sees_memory_that_comes_and_goes() {
        let before = resident_bytes().expect("measured on this system");
        let memory = PeakMemory::start();
        // Through `black_box`, or an optimised build never makes the allocation.
        let big = std::hint::black_box(vec![1u8; 256 << 20]);
        std::thread::sleep(Duration::from_millis(120));
        drop(big);
        std::thread::sleep(Duration::from_millis(60));
        let peak = memory.finish();
        assert!(peak >= before + (200 << 20), "peak {peak}, before {before}");
    }

    #[test]
    fn an_unknown_network_is_named_in_the_error() {
        let message = is_valid_address("anything", "narnia").unwrap_err().message;
        assert!(message.contains("narnia"), "{message}");
    }
}
