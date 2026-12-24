//! Planning a send: input selection, membership proofs, outputs, change,
//! and the primitive witness the prover consumes. Ported from the desktop
//! wallet's spend path, minus the retry loop and the node round trips, which
//! the JavaScript side drives.

use anyhow::anyhow;
use anyhow::bail;
use anyhow::Context;
use anyhow::Result;
use neptune_consensus::block::block_header::BlockHeader;
use neptune_consensus::transaction::announcement::Announcement;
use neptune_consensus::transaction::lock_script::LockScriptAndWitness;
use neptune_consensus::transaction::primitive_witness::PrimitiveWitness;
use neptune_consensus::transaction::transaction_kernel::TransactionKernel;
use neptune_primitives::mast_hash::MastHash;
use neptune_primitives::network::Network;
use num_traits::CheckedAdd;
use rand::RngExt;
use num_traits::CheckedSub;
use num_traits::Zero;
use neptune_consensus::transaction::transaction_proof::TransactionProof;
use neptune_consensus::transaction::transparent_input::TransparentInput;
use neptune_consensus::transaction::utxo::Utxo;
use neptune_consensus::transaction::validity::proof_collection::ProofCollection;
use neptune_consensus::transaction::Transaction;
use neptune_consensus::type_scripts::native_currency_amount::NativeCurrencyAmount;
use neptune_mutator_set::mutator_set_accumulator::MutatorSetAccumulator;
use neptune_primitives::timestamp::Timestamp;
use neptune_rpc_api::model::block::header::RpcBlockHeader;
use neptune_rpc_api::model::block::transaction_kernel::RpcAbsoluteIndexSet;
use neptune_rpc_api::model::wallet::mutator_set::RpcMsMembershipSnapshot;
use neptune_rpc_api::model::wallet::transaction::RpcTransaction;
use neptune_wallet::address::ReceivingAddress;
use neptune_wallet::tasm_lib::prelude::Digest;
use neptune_wallet::tasm_lib::triton_vm::prelude::Program;
use neptune_wallet::transaction_details::TransactionDetails;
use neptune_wallet::transaction_output::TxOutput;
use neptune_wallet::transaction_output::TxOutputList;
use neptune_wallet::unlocked_utxo::UnlockedUtxo;
use neptune_wallet::utxo_notification::UtxoNotificationMethod;
use serde::Deserialize;
use serde::Serialize;

use crate::account::parse_recipient;
use crate::account::Account;
use crate::account::KeyKind;
use crate::amount;
use crate::heir;
use crate::names;
use crate::shared;
use crate::scan::StoredUtxo;

/// How a send that met a new block between its two questions to the node
/// fails: the membership proofs and the tip are from different blocks.
/// Nothing was proved yet, so the app builds again rather than saying so.
pub const TIP_MOVED: &str = "a new block arrived while the send was being built";

/// The most recipients one send pays. Each is an output the proof covers
/// and an announcement the transaction carries; the cost per recipient is
/// small next to an input's, but a list without end is not a send a phone
/// should be asked to prove.
pub const MAX_PAYMENTS: usize = 10;

/// One payment in a send: who is paid, and how much.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Payment {
    pub recipient: String,
    /// NPT, decimal text, for the record when `amount_nau` is given.
    #[serde(default)]
    pub amount: String,
    /// The amount in nau, exactly as the review step showed it.
    #[serde(default)]
    pub amount_nau: Option<String>,
}

/// What the user asked for.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct SendRequest {
    /// Who is paid and how much, in the order of the outputs. Empty in a
    /// request from before a send could pay several, which names its one
    /// recipient and amount in the two fields below instead.
    #[serde(default)]
    pub payments: Vec<Payment>,
    #[serde(default)]
    pub recipient: String,
    /// NPT, decimal text.
    #[serde(default)]
    pub amount: String,
    /// NPT, decimal text.
    pub fee: String,
    /// Whether lustration announcements may be added if the tip requires them.
    #[serde(default)]
    pub accept_lustration: bool,
    /// The amount and the fee in nau, exactly as the review step showed
    /// them. When present they are what is sent, and the decimal texts are
    /// for the record only: parsing the same text twice, once for the screen
    /// and once here, let the two disagree about what a space means.
    #[serde(default)]
    pub amount_nau: Option<String>,
    #[serde(default)]
    pub fee_nau: Option<String>,
    /// The viewing-address key the change goes to, as the ledger's
    /// `change_key` chose it. None: the first generation key.
    #[serde(default)]
    pub change_viewing_index: Option<u64>,
}

/// An amount: the exact nau when given, else the decimal text.
fn one_amount(nau: &Option<String>, text: &str) -> Result<NativeCurrencyAmount> {
    let value = match nau {
        Some(nau) => amount::from_nau_string(nau)?,
        None => amount::parse(text)?,
    };
    if value.is_negative() {
        bail!("amount must not be negative");
    }
    Ok(value)
}

impl SendRequest {
    /// Each recipient with its amount, in the order of the outputs.
    pub fn payments(&self) -> Result<Vec<(String, NativeCurrencyAmount)>> {
        let list = if self.payments.is_empty() {
            vec![(self.recipient.clone(), one_amount(&self.amount_nau, &self.amount)?)]
        } else {
            self.payments
                .iter()
                .map(|p| Ok((p.recipient.clone(), one_amount(&p.amount_nau, &p.amount)?)))
                .collect::<Result<Vec<_>>>()?
        };
        if list.len() > MAX_PAYMENTS {
            bail!("a send can pay at most {MAX_PAYMENTS} recipients");
        }
        Ok(list)
    }

    /// What all the recipients get together, and the fee.
    pub fn amounts(&self) -> Result<(NativeCurrencyAmount, NativeCurrencyAmount)> {
        let mut total = NativeCurrencyAmount::zero();
        for (_, value) in self.payments()? {
            total = total.checked_add(&value).ok_or_else(|| anyhow!("the amounts overflow"))?;
        }
        Ok((total, one_amount(&self.fee_nau, &self.fee)?))
    }
}

/// Inputs chosen for a send, plus the absolute index sets to pass as the
/// single positional parameter of `wallet_restoreMembershipProof`.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct InputPlan {
    pub inputs: Vec<StoredUtxo>,
    pub absolute_index_sets: Vec<RpcAbsoluteIndexSet>,
    pub total_in_nau: String,
}

/// Everything the app needs after planning: the witness for the prover, the
/// kernel for assembly, and bookkeeping for the pending record.
#[derive(Clone, Debug)]
pub struct SendPlan {
    pub witness: Vec<u8>,
    pub kernel: Vec<u8>,
    pub summary: SendSummary,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct SendSummary {
    pub txid: String,
    pub input_hashes: Vec<String>,
    /// What the recipients get together.
    pub amount_nau: String,
    pub fee_nau: String,
    pub change_nau: Option<String>,
    /// Canonical commitments of the outputs, in kernel order: one per
    /// payment, in the request's order, then the change when there is any.
    /// The explorer's keys.
    pub output_commitments: Vec<String>,
    pub timestamp_ms: u64,
    pub built_against_height: u64,
    pub built_against_hash: String,
    pub requires_lustration: bool,
}

/// Pick inputs largest first until they cover amount plus fee, skipping
/// time-locked UTXOs. `now_ms` is the wall clock for the time-lock check.
pub fn plan_inputs(unspent: &[StoredUtxo], request: &SendRequest, now_ms: u64) -> Result<InputPlan> {
    let (amount, fee) = request.amounts()?;
    let target = amount
        .checked_add(&fee)
        .ok_or_else(|| anyhow!("amount plus fee overflows"))?;

    let mut candidates: Vec<&StoredUtxo> = unspent
        .iter()
        .filter(|u| u.release_date_ms.is_none_or(|release| release <= now_ms))
        .collect();
    // Largest first: every input adds a lock-script proof and grows the
    // removal-records-integrity table, which sets the prover's memory peak;
    // a phone can only prove a transaction with few inputs. Ties by age.
    candidates.sort_by(|a, b| {
        b.recovery
            .utxo
            .get_native_currency_amount()
            .cmp(&a.recovery.utxo.get_native_currency_amount())
            .then(a.recovery.aocl_index.cmp(&b.recovery.aocl_index))
    });

    let mut chosen = Vec::new();
    let mut total = NativeCurrencyAmount::zero();
    for utxo in candidates {
        if total >= target {
            break;
        }
        total = total
            .checked_add(&utxo.recovery.utxo.get_native_currency_amount())
            .ok_or_else(|| anyhow!("input sum overflows"))?;
        chosen.push(utxo.clone());
    }
    if total < target {
        bail!(
            "insufficient funds: {} available, {} needed",
            amount::format(total),
            amount::format(target)
        );
    }

    let absolute_index_sets = chosen
        .iter()
        .map(|u| u.absolute_index_set().into())
        .collect();
    Ok(InputPlan {
        inputs: chosen,
        absolute_index_sets,
        total_in_nau: amount::to_nau_string(total),
    })
}

/// The change of a send built against `build_height`, announced on chain so
/// the ordinary scan finds it and no expected-UTXO bookkeeping is needed.
/// A key of its own for each send keeps sends from sharing a receiver
/// identifier, and a viewing key's announcement is short.
pub fn change_output(account: &mut Account, request: &SendRequest, build_height: u64, amount: NativeCurrencyAmount) -> TxOutput {
    let (kind, index) = match request.change_viewing_index {
        Some(index) => (KeyKind::Viewing, index),
        None => (KeyKind::Generation, 0),
    };
    let address = account.key(kind, index).to_address();
    let randomness = account.entropy().generate_sender_randomness(build_height.into(), address.privacy_digest());
    TxOutput::onchain_native_currency(amount, randomness, address, true)
}

/// Where one payment of a send goes: an address, a vault with an heir, or an
/// address of one's own that is being given a name on the way.
enum Payee {
    Address(Box<ReceivingAddress>),
    Named(Box<ReceivingAddress>, Announcement),
    Vault(Box<heir::Coin>),
}

/// `abyss-name:1:<name>:<address>`: pay the address, and claim the name for it.
pub const NAME_PREFIX: &str = "abyss-name:1:";

impl Payee {
    fn parse(text: &str, network: Network) -> Result<Self> {
        let text = text.trim();
        if text.starts_with(heir::HEIR_PREFIX) {
            bail!("this is an heir's code, which takes money out of a vault and is not an address to pay to");
        }
        if text.starts_with(heir::VAULT_PREFIX) {
            let code = heir::Code::parse(text)?;
            code.terms().payable(network)?;
            return Ok(Payee::Vault(Box::new(code.terms().coin())));
        }
        if text.starts_with(shared::SHARED_PREFIX) {
            let vault = shared::Vault::parse(text)?;
            vault.payable(network)?;
            return Ok(Payee::Vault(Box::new(vault.coin())));
        }
        if let Some(rest) = text.strip_prefix(NAME_PREFIX) {
            // A lookup still rests on one node's word (names.rs), so no name is sold for real money.
            if network == Network::Main {
                bail!("Names are for the test networks for now. Nothing was sent.");
            }
            let (name, address) = rest.split_once(':').ok_or_else(|| anyhow!("this claim of a name is cut short"))?;
            return Ok(Payee::Named(Box::new(parse_recipient(address, network)?), names::claim(name, address, network)?));
        }
        Ok(Payee::Address(Box::new(parse_recipient(text, network)?)))
    }

    /// The one who gets it, for telling two payments of a send apart.
    fn digest(&self) -> Digest {
        match self {
            Payee::Address(address) | Payee::Named(address, _) => address.privacy_digest(),
            Payee::Vault(coin) => coin.receiver_preimage.hash(),
        }
    }
}

/// Whether a send can pay `text`.
pub fn is_payable(text: &str, network: Network) -> bool {
    Payee::parse(text, network).is_ok()
}

/// Build the transaction details and primitive witness for a send.
///
/// `snapshot` must be the node's answer to the membership-proof request from
/// `plan_inputs`, and `tip_header` the tip it was synced to.
pub fn build_send(
    account: &mut Account,
    inputs: &[StoredUtxo],
    snapshot: RpcMsMembershipSnapshot,
    tip_header: RpcBlockHeader,
    request: &SendRequest,
    now_ms: u64,
) -> Result<SendPlan> {
    build(account, inputs, snapshot, tip_header, request, now_ms, None)
}

/// A vault's code of any kind, as far as finding and opening its coin goes.
pub enum VaultCode {
    Heir(heir::Code),
    Shared(Box<shared::Vault>),
    Spend(Box<shared::Spend>),
}

impl VaultCode {
    pub fn parse(text: &str) -> Result<Self> {
        let start = text.trim();
        Ok(if start.starts_with(shared::SPEND_PREFIX) {
            Self::Spend(Box::new(shared::Spend::parse(text)?))
        } else if start.starts_with(shared::SHARED_PREFIX) {
            Self::Shared(Box::new(shared::Vault::parse(text)?))
        } else {
            Self::Heir(heir::Code::parse(text)?)
        })
    }

    pub fn coin(&self) -> heir::Coin {
        match self {
            Self::Heir(code) => code.terms().coin(),
            Self::Shared(vault) => vault.coin(),
            Self::Spend(spend) => spend.vault.coin(),
        }
    }
}

/// What a vault's coin needs that an ordinary one does not.
struct FromVault<'a> {
    utxo: Utxo,
    /// The output's randomness when the vault's rule fixes it.
    randomness: Option<Digest>,
    /// The lock with what opens it, once the transaction is settled.
    open: Box<dyn Fn(&TransactionKernel) -> Result<LockScriptAndWitness> + 'a>,
    program: Program,
}

/// The same for the coin of a vault: with an heir, by either of its codes, or
/// shared, by an approval enough members have signed.
pub fn build_vault_send(
    account: &mut Account,
    code: &VaultCode,
    inputs: &[StoredUtxo],
    snapshot: RpcMsMembershipSnapshot,
    tip_header: RpcBlockHeader,
    request: &SendRequest,
    now_ms: u64,
) -> Result<SendPlan> {
    let coin = code.coin();
    if coin.network != account.network() {
        bail!("this vault is on another network");
    }
    let from = match code {
        VaultCode::Heir(code) => {
            let opener = code.opener(account)?;
            let terms = *code.terms();
            FromVault { utxo: coin.utxo, randomness: None, open: Box::new(move |kernel| opener.opened(&terms, kernel)), program: terms.program() }
        }
        VaultCode::Spend(spend) => {
            if request.payments()? != [(spend.to.clone(), spend.paid()?)] || request.amounts()?.1 != spend.fee || inputs.len() != 1 {
                bail!("this is not the payment that was approved");
            }
            FromVault { utxo: coin.utxo, randomness: Some(spend.output_randomness()), open: Box::new(|kernel| spend.opened(kernel)), program: spend.vault.program() }
        }
        VaultCode::Shared(_) => bail!("A shared vault opens with an approval its members have signed."),
    };
    build(account, inputs, snapshot, tip_header, request, now_ms, Some(from))
}

fn build(
    account: &mut Account,
    inputs: &[StoredUtxo],
    snapshot: RpcMsMembershipSnapshot,
    tip_header: RpcBlockHeader,
    request: &SendRequest,
    now_ms: u64,
    vault: Option<FromVault>,
) -> Result<SendPlan> {
    let network = account.network();
    let (amount, fee) = request.amounts()?;
    // Every address is read before anything else, so a bad one stops the
    // send at once. Sender randomness comes from the height and the
    // receiver, so two payments to one address in one send would share it,
    // and with equal amounts they would be the same output twice: one
    // payment of the sum does the same job.
    let mut payments = Vec::new();
    for (text, value) in request.payments()? {
        let payee = Payee::parse(&text, network)?;
        if payments.iter().any(|(earlier, _): &(Payee, NativeCurrencyAmount)| earlier.digest() == payee.digest()) {
            bail!("the same address is paid twice in this send; pay it once, with the two amounts together");
        }
        if let Payee::Vault(coin) = &payee {
            if coin.amount != value {
                bail!("this vault is made for {} NPT, and only for that", amount::format(coin.amount));
            }
        }
        payments.push((payee, value));
    }

    let tip_header: BlockHeader = tip_header.into();
    let synced_height: u64 = snapshot.synced_height.value();
    let synced_hash = snapshot.synced_hash;
    let tip_height: u64 = tip_header.height.into();
    if synced_height != tip_height {
        // The app recognises this sentence and builds again at once.
        bail!("{TIP_MOVED} (proofs for block {synced_height}, tip {tip_height})");
    }
    if snapshot.membership_proofs.len() != inputs.len() {
        bail!(
            "node returned {} membership proofs for {} inputs",
            snapshot.membership_proofs.len(),
            inputs.len()
        );
    }

    // Unlock the inputs with their keys and membership proofs. Each proof is
    // held against the mutator set it came with: one that does not verify
    // would cost minutes of proving and end in a prover crash, whose text
    // dumps the VM's state. Better to stop here, in a sentence.
    let mutator_set = MutatorSetAccumulator::from(snapshot.synced_mutator_set);
    let mut unlocked = Vec::with_capacity(inputs.len());
    for (proof_data, input) in snapshot.membership_proofs.into_iter().zip(inputs) {
        let recovery = &input.recovery;
        let membership_proof = proof_data
            .extract_ms_membership_proof(
                recovery.aocl_index,
                recovery.sender_randomness,
                recovery.receiver_preimage,
            )
            .ok_or_else(|| anyhow!("node returned a bad membership proof for {}", input.hash))?;
        if !mutator_set.verify(neptune_wallet::tasm_lib::prelude::Tip5::hash(&recovery.utxo), &membership_proof) {
            bail!("Nothing was sent: what the node says about one of your coins does not add up. The coin may have been spent already, or a block may have arrived at the wrong moment. Wait for the next block, then try again; if it keeps happening, try another node.");
        }
        let lock = if let Some(from) = &vault {
            // What opens it depends on the finished transaction: filled in below.
            if recovery.utxo != from.utxo {
                bail!("input {} is not this vault's", input.hash);
            }
            LockScriptAndWitness::new(from.program.clone())
        } else {
            let key = account.key(input.key_kind, input.key_index).clone();
            if key.lock_script_hash() != recovery.utxo.lock_script_hash() {
                bail!("input {} does not belong to {:?} key {}", input.hash, input.key_kind, input.key_index);
            }
            key.lock_script_and_witness()
        };
        unlocked.push(UnlockedUtxo::unlock(recovery.utxo.clone(), lock, membership_proof));
    }

    // One output per payment, in the request's order, each announced on
    // chain. Owned when it pays one of our own keys.
    let mut outputs: Vec<TxOutput> = Vec::with_capacity(payments.len() + 1);
    let mut extra: Vec<Announcement> = Vec::new();
    for (payee, value) in &payments {
        let recipient = match payee {
            Payee::Address(recipient) => recipient,
            Payee::Named(recipient, claim) => {
                // A name is claimed for an address of one's own. A code from
                // somebody else would pay them and give them the name.
                if account.key_for_lock_script_hash(recipient.lock_script_hash()).is_none() {
                    bail!("This would give the name to an address that is not yours, and pay it. Nothing was sent. Take a name under Names, never from a text somebody sent you.");
                }
                extra.push(claim.clone());
                recipient
            }
            Payee::Vault(coin) => {
                // Nobody's address: those who have the vault's code find it by that.
                extra.push(coin.announcement());
                outputs.push(TxOutput::new(
                    coin.utxo.clone(),
                    coin.sender_randomness,
                    coin.receiver_preimage.hash(),
                    UtxoNotificationMethod::None,
                    false,
                    false,
                ));
                continue;
            }
        };
        let utxo = Utxo::new_native_currency(recipient.lock_script_hash(), *value);
        let owned = account.key_for_lock_script_hash(utxo.lock_script_hash()).is_some();
        let sender_randomness = vault
            .as_ref()
            .and_then(|from| from.randomness)
            .unwrap_or_else(|| {
                // Our own outputs are known again by this rule (scan.rs). For
                // anyone else's a fresh number: by the rule, the same amount
                // to the same address twice between two blocks would be two
                // identical outputs, which exchanges have taken for one.
                if owned {
                    account.entropy().generate_sender_randomness(tip_header.height, recipient.privacy_digest())
                } else {
                    rand::rng().random()
                }
            });
        outputs.push(TxOutput::new(
            utxo,
            sender_randomness,
            recipient.privacy_digest(),
            UtxoNotificationMethod::OnChain((**recipient).clone()),
            owned,
            false,
        ));
    }

    let total_in: NativeCurrencyAmount = unlocked
        .iter()
        .map(|u| u.utxo.get_native_currency_amount())
        .sum();
    let total_out = amount
        .checked_add(&fee)
        .ok_or_else(|| anyhow!("amount plus fee overflows"))?;
    if total_in < total_out {
        bail!("inputs cover {} but {} is needed", amount::format(total_in), amount::format(total_out));
    }
    let change_amount = total_in
        .checked_sub(&total_out)
        .ok_or_else(|| anyhow!("change underflow"))?;
    let change_nau = if change_amount.is_positive() {
        outputs.push(change_output(account, request, tip_height, change_amount));
        Some(amount::to_nau_string(change_amount))
    } else {
        None
    };

    let timestamp = Timestamp::millis(now_ms);
    let mut details = TransactionDetails::new_without_coinbase(
        unlocked.clone(),
        TxOutputList::from(outputs),
        fee,
        timestamp,
        mutator_set,
        network,
    )
    .with_announcements(extra);

    let mut requires_lustration = false;
    if let Ok(status) = tip_header.pow.lustration_status() {
        let transparent: Vec<TransparentInput> = unlocked.into_iter().map(Into::into).collect();
        let lustrations = Announcement::lustration_announcements(status, &transparent);
        if !lustrations.is_empty() {
            requires_lustration = true;
            if !request.accept_lustration {
                bail!("this send requires lustration announcements; confirm to proceed");
            }
            details = details.with_announcements(lustrations);
        }
    }

    let mut witness = details.primitive_witness();
    let kernel = witness.kernel.clone();
    if let Some(from) = &vault {
        let opened = (from.open)(&kernel)?;
        witness.lock_scripts_and_witnesses.iter_mut().for_each(|lock| *lock = opened.clone());
    }
    // The node identifies a transaction by its kernel MAST hash.
    let txid = kernel.mast_hash().to_hex();

    Ok(SendPlan {
        witness: bincode::serialize(&witness).context("encode witness")?,
        kernel: bincode::serialize(&kernel).context("encode kernel")?,
        summary: SendSummary {
            txid,
            input_hashes: inputs.iter().map(|u| u.hash.clone()).collect(),
            amount_nau: amount::to_nau_string(amount),
            fee_nau: amount::to_nau_string(fee),
            change_nau,
            output_commitments: kernel
                .outputs
                .iter()
                .map(|record| record.canonical_commitment.to_hex())
                .collect(),
            timestamp_ms: now_ms,
            built_against_height: tip_height,
            built_against_hash: synced_hash.to_hex(),
            requires_lustration,
        },
    })
}

/// A mock ProofCollection for networks whose nodes accept only mock proofs
/// (regtest). Real proofs are rejected there, so the prover is bypassed.
pub fn mock_proof_collection(witness: &[u8]) -> Result<Vec<u8>> {
    let witness: PrimitiveWitness = bincode::deserialize(witness).context("decode witness")?;
    let collection = ProofCollection::produce_mock(&witness, true);
    bincode::serialize(&collection).context("encode proof collection")
}

/// Combine the kernel from `build_send` with the proof collection from the
/// prover into the transaction to pass as the single positional parameter
/// of `wallet_submitTransaction`.
pub fn assemble_submission(kernel: &[u8], proof_collection: &[u8]) -> Result<RpcTransaction> {
    let kernel: TransactionKernel = bincode::deserialize(kernel).context("decode kernel")?;
    let proof: ProofCollection =
        bincode::deserialize(proof_collection).context("decode proof collection")?;
    let transaction = Transaction {
        kernel,
        proof: TransactionProof::ProofCollection(proof),
    };
    RpcTransaction::try_from(transaction).map_err(|e| anyhow!("transaction is not transferable: {e}"))
}
