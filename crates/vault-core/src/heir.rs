//! A vault with an heir: one coin that its owner can take back at any time,
//! and that an heir can take from a chosen date on. The rule is in the coin
//! itself, as its lock script, so nobody has to be trusted to apply it: the
//! network refuses a transaction whose proof does not show that the script
//! ran to its end.
//!
//! The script is written out here in full rather than put together from
//! tasm-lib's snippets, since its hash is what the coin is locked to: a new
//! release of the library must not be able to change it.
//!
//! Hardly for real money yet: on the main network `payable` refuses more than
//! a small trial until people other than its authors have read the script.

use anyhow::anyhow;
use anyhow::bail;
use anyhow::Context;
use anyhow::Result;
use itertools::Itertools;
use neptune_consensus::transaction::announcement::Announcement;
use neptune_consensus::transaction::lock_script::LockScriptAndWitness;
use neptune_consensus::transaction::transaction_kernel::TransactionKernel;
use neptune_consensus::transaction::transaction_kernel::TransactionKernelField;
use neptune_consensus::transaction::utxo::Utxo;
use neptune_consensus::type_scripts::native_currency_amount::NativeCurrencyAmount;
use neptune_mutator_set::addition_record::AdditionRecord;
use neptune_mutator_set::commit;
use neptune_primitives::announcement_flag::AnnouncementFlag;
use neptune_primitives::mast_hash::MastHash;
use neptune_primitives::network::Network;
use neptune_rpc_api::model::wallet::block::RpcWalletBlock;
use neptune_wallet::incoming_utxo::IncomingUtxoRecoveryData;
use neptune_wallet::tasm_lib::prelude::Digest;
use neptune_wallet::tasm_lib::prelude::Tip5;
use neptune_wallet::tasm_lib::triton_vm;
use neptune_wallet::tasm_lib::triton_vm::prelude::triton_asm;
use neptune_wallet::tasm_lib::triton_vm::prelude::triton_instr;
use neptune_wallet::tasm_lib::triton_vm::prelude::BFieldElement;
use neptune_wallet::tasm_lib::triton_vm::prelude::NonDeterminism;
use neptune_wallet::tasm_lib::triton_vm::prelude::Program;
use rand::RngExt;
use serde::Deserialize;
use serde::Serialize;
use sha2::Digest as _;
use sha2::Sha256;

use crate::account::Account;
use crate::account::KeyKind;
use crate::amount;
use crate::chain;
use crate::scan::coin_key;
use crate::scan::NextKeyIndices;
use crate::scan::ScanResult;
use crate::scan::ScannedBlock;
use crate::scan::StoredUtxo;

/// The most a vault of either kind may hold on the main network, in NPT, until
/// people other than its authors have read its rule: a sum one can lose.
const TRIAL_MOST: u32 = 5;

/// Whether a new kind of lock may hold `amount` on `network`. The app asks
/// before it offers even this much there (Settings, Advanced).
pub(crate) fn trial(network: Network, amount: NativeCurrencyAmount) -> Result<()> {
    if network == Network::Main && amount > NativeCurrencyAmount::coins(TRIAL_MOST) {
        bail!("On the main network a vault holds {TRIAL_MOST} NPT at most for now: its rule has not been checked by others.");
    }
    Ok(())
}

/// Dates are milliseconds since 1970, held below 2^62: the script compares
/// them by subtracting, which only tells which is later when neither wraps.
const DATE_LIMIT: u64 = 1 << 62;

/// The owner's secret is drawn from the seed phrase the way sender
/// randomness is, at a block height no chain reaches.
const OWNER_HEIGHT: u64 = 0xabb0_55ab_b055;

pub(crate) fn bfe(value: u64) -> BFieldElement {
    BFieldElement::new(value)
}

/// One digest drawn from another, `n` telling the uses apart.
pub(crate) fn drawn(from: Digest, n: u64) -> Digest {
    Tip5::hash_varlen(&[from.values().to_vec(), vec![bfe(n)]].concat())
}

/// The coin of a vault of either kind (shared.rs has the other), as anyone
/// with its code finds it.
#[derive(Clone, Debug)]
pub struct Coin {
    pub network: Network,
    pub amount: NativeCurrencyAmount,
    pub utxo: Utxo,
    pub sender_randomness: Digest,
    pub receiver_preimage: Digest,
    /// Its first two numbers go in the open and let a node's index find the
    /// block; they say nothing to anyone without the code.
    pub mark: Digest,
}

impl Coin {
    pub fn flag(&self) -> AnnouncementFlag {
        let marks = self.mark.values();
        AnnouncementFlag { flag: marks[0], receiver_id: marks[1] }
    }

    pub fn announcement(&self) -> Announcement {
        let AnnouncementFlag { flag, receiver_id } = self.flag();
        Announcement::new(vec![flag, receiver_id])
    }

    fn addition_record(&self) -> AdditionRecord {
        commit(Tip5::hash(&self.utxo), self.sender_randomness, self.receiver_preimage.hash())
    }
}

/// What a vault is, for whoever pays into it or looks for it. None of this spends.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Terms {
    pub network: Network,
    /// From when on the heir can take it, in milliseconds since 1970.
    pub date_ms: u64,
    pub amount: NativeCurrencyAmount,
    /// Hash of the owner's secret.
    pub owner: Digest,
    /// Hash of the heir's secret.
    pub heir: Digest,
    /// Finds the coin on the chain.
    pub find: Digest,
}

/// What the owner hands to the heir: `secret` is worth the money from the date on.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct HeirKey {
    pub terms: Terms,
    /// The chain's height when the vault was made: nothing before it needs reading.
    pub height: u64,
    secret: Digest,
}

/// A code as text: `abyss-vault:1:…` pays or finds a vault, `abyss-heir:1:…` is the heir's.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Code {
    Vault(Terms),
    Heir(HeirKey),
}

pub const VAULT_PREFIX: &str = "abyss-vault:1:";
pub const HEIR_PREFIX: &str = "abyss-heir:1:";

fn heir_secret(secret: Digest) -> Digest {
    drawn(secret, 1)
}

fn owner_secret(account: &Account, find: Digest) -> Digest {
    account.entropy().generate_sender_randomness(OWNER_HEIGHT.into(), find)
}

fn check_of(text: &str) -> String {
    hex::encode(&Sha256::digest(text.as_bytes())[..4])
}

/// The last value of a code is a check of all before it, so a slip of the
/// pen or a cut shows.
pub(crate) fn split_check(text: &str) -> Result<()> {
    match text.rsplit_once(':') {
        Some((before, check)) if check_of(before) == check => Ok(()),
        _ => bail!("this code is damaged or cut short"),
    }
}

pub(crate) fn checked(text: String) -> String {
    let check = check_of(&text);
    format!("{text}:{check}")
}

pub(crate) fn digest(text: &str) -> Result<Digest> {
    Digest::try_from_hex(text).map_err(|_| anyhow!("this code is damaged"))
}

impl Code {
    pub fn parse(text: &str) -> Result<Self> {
        let text = text.trim();
        let (heir, rest) = if let Some(rest) = text.strip_prefix(HEIR_PREFIX) {
            (true, rest)
        } else if let Some(rest) = text.strip_prefix(VAULT_PREFIX) {
            (false, rest)
        } else {
            bail!("this is not the code of a vault");
        };
        split_check(text)?;
        let fields = rest.split(':').collect_vec();
        let [network, height, date, nau, owner, a, b, _] = fields[..] else {
            bail!("this code is damaged or cut short");
        };
        let network: Network = network.parse().map_err(|_| anyhow!("this code is damaged"))?;
        let height: u64 = height.parse().context("this code is damaged")?;
        let date_ms: u64 = date.parse().context("this code is damaged")?;
        let amount = amount::from_nau_string(nau).context("this code is damaged")?;
        if date_ms == 0 || date_ms >= DATE_LIMIT || !amount.is_positive() {
            bail!("this code is damaged");
        }
        let owner = digest(owner)?;
        let (a, b) = (digest(a)?, digest(b)?);
        if heir {
            let terms = Terms { network, date_ms, amount, owner, heir: heir_secret(a).hash(), find: drawn(a, 2) };
            if terms.find != b {
                bail!("this code is damaged");
            }
            Ok(Code::Heir(HeirKey { terms, height, secret: a }))
        } else {
            Ok(Code::Vault(Terms { network, date_ms, amount, owner, heir: a, find: b }))
        }
    }

    pub fn terms(&self) -> &Terms {
        match self {
            Code::Vault(terms) => terms,
            Code::Heir(key) => &key.terms,
        }
    }

    /// The secrets that open the vault: the owner's from the seed phrase, the heir's from the code.
    pub fn opener(&self, account: &Account) -> Result<Opener> {
        Ok(match self {
            Code::Heir(key) => Opener::Heir(heir_secret(key.secret)),
            Code::Vault(terms) => {
                let secret = owner_secret(account, terms.find);
                if secret.hash() != terms.owner {
                    bail!("This vault was made by another wallet, so this one cannot take it back.");
                }
                Opener::Owner(secret)
            }
        })
    }
}

impl std::fmt::Display for Terms {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let nau = amount::to_nau_string(self.amount);
        f.write_str(&checked(format!("{VAULT_PREFIX}{}:0:{}:{nau}:{}:{}:{}", self.network, self.date_ms, self.owner.to_hex(), self.heir.to_hex(), self.find.to_hex())))
    }
}

impl std::fmt::Display for HeirKey {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let Terms { network, date_ms, amount, owner, find, .. } = &self.terms;
        let nau = amount::to_nau_string(*amount);
        f.write_str(&checked(format!("{HEIR_PREFIX}{network}:{}:{date_ms}:{nau}:{}:{}:{}", self.height, owner.to_hex(), self.secret.to_hex(), find.to_hex())))
    }
}

/// The two codes of a new vault.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct NewVault {
    /// Pays into it, and with this wallet's seed phrase takes it back.
    pub vault: String,
    /// For the heir.
    pub heir: String,
}

/// Make up a vault for `account`. Nothing is paid yet.
pub fn new_vault(account: &Account, date_ms: u64, amount: NativeCurrencyAmount, height: u64) -> Result<NewVault> {
    if date_ms == 0 || date_ms >= DATE_LIMIT {
        bail!("this date cannot be used");
    }
    if !amount.is_positive() {
        bail!("the amount must be more than zero");
    }
    let secret: Digest = rand::rng().random();
    let find = drawn(secret, 2);
    let terms = Terms {
        network: account.network(),
        date_ms,
        amount,
        owner: owner_secret(account, find).hash(),
        heir: heir_secret(secret).hash(),
        find,
    };
    Ok(NewVault { vault: terms.to_string(), heir: HeirKey { terms, height, secret }.to_string() })
}

impl Terms {
    /// Whether this vault may be paid into on this network.
    pub fn payable(&self, network: Network) -> Result<()> {
        if self.network != network {
            bail!("this vault is on another network");
        }
        trial(network, self.amount)
    }

    /// The rule, as the network runs it.
    ///
    /// It reads which way it is opened: 0 for the owner, anything else for
    /// the heir. The owner shows the owner's secret. The heir shows the
    /// heir's, then the time written in the transaction: that it is really
    /// the one written there, by hashing it up to the transaction's own
    /// identifier (leaf 5 of a tree of 8), and that it is not before the
    /// date. The network takes no transaction dated later than its block,
    /// so the heir cannot write a later time than it is.
    pub fn program(&self) -> Program {
        let push = |digest: Digest| digest.values().iter().rev().map(|e| triton_instr!(push e.value())).collect_vec();
        let owner = push(self.owner);
        let heir = push(self.heir);
        let minus_date = (-bfe(self.date_ms)).value();
        let half_limit = DATE_LIMIT >> 32;
        let leaf = 8 + TransactionKernelField::Timestamp as u64;
        Program::new(&triton_asm!(
                divine 1
                skiz
                    call heir_opens

                push 0 push 0 push 0 push 0 push 0
                divine 5
                hash
                {&owner}
                assert_vector
                read_io 5
                halt

            heir_opens:
                push 0 push 0 push 0 push 0 push 0
                divine 5
                hash
                {&heir}
                assert_vector
                pop 5
                read_io 5
                // _ [transaction]

                divine 1
                // _ [transaction] time

                // the time is below the limit
                dup 0
                split
                pop 1
                push {half_limit}
                swap 1
                lt
                assert

                // and so is the time less the date, so it is not before it
                dup 0
                push {minus_date}
                add
                split
                pop 1
                push {half_limit}
                swap 1
                lt
                assert
                // _ [transaction] time

                // the time's hash, padded as hash_varlen pads one element
                push 0 push 0 push 0 push 0
                push 0 push 0 push 0 push 0
                push 1
                pick 9
                sponge_init
                sponge_absorb
                sponge_squeeze
                pick 5 pick 6 pick 7 pick 8 pick 9
                pop 5
                // _ [transaction] [leaf]

                push {leaf}
                place 5
                merkle_step
                merkle_step
                merkle_step
                // _ [transaction] 1 [root]

                pick 5
                push 1
                eq
                assert
                // _ [transaction] [root]
                assert_vector
                halt
        ))
    }

    pub fn utxo(&self) -> Utxo {
        Utxo::new_native_currency(self.program().hash(), self.amount)
    }

    pub fn receiver_preimage(&self) -> Digest {
        drawn(self.find, 1)
    }

    pub fn sender_randomness(&self) -> Digest {
        drawn(self.find, 2)
    }

    pub fn coin(&self) -> Coin {
        Coin {
            network: self.network,
            amount: self.amount,
            utxo: self.utxo(),
            sender_randomness: self.sender_randomness(),
            receiver_preimage: self.receiver_preimage(),
            mark: drawn(self.find, 3),
        }
    }
}

/// Whoever opens the vault, with their secret.
#[derive(Clone, Copy)]
pub enum Opener {
    Owner(Digest),
    Heir(Digest),
}

impl Opener {
    /// The script with what it asks for. The heir's part depends on the
    /// transaction, and is made once that is settled.
    pub fn open(&self, terms: &Terms, kernel: &TransactionKernel) -> LockScriptAndWitness {
        let witness = match self {
            Opener::Owner(secret) => NonDeterminism::new([vec![bfe(0)], secret.reversed().values().to_vec()].concat()),
            Opener::Heir(secret) => {
                NonDeterminism::new([vec![bfe(1)], secret.reversed().values().to_vec(), vec![kernel.timestamp.0]].concat())
                    .with_digests(kernel.mast_path(TransactionKernelField::Timestamp))
            }
        };
        LockScriptAndWitness::new_with_nondeterminism(terms.program(), witness)
    }

    /// The same, run here first: better a sentence than minutes of proving that end in a refusal.
    pub fn opened(&self, terms: &Terms, kernel: &TransactionKernel) -> Result<LockScriptAndWitness> {
        let lock = self.open(terms, kernel);
        if !accepts(&lock, kernel) {
            match self {
                Opener::Heir(_) if kernel.timestamp.0.value() < terms.date_ms => bail!("The date of this vault has not come yet. The network goes by the time of its newest block: on the day itself, wait for the next block, about ten minutes."),
                _ => bail!("The vault did not open. Nothing was sent."),
            }
        }
        Ok(lock)
    }
}

/// Whether the network would take this lock script and witness for this transaction.
pub fn accepts(lock: &LockScriptAndWitness, kernel: &TransactionKernel) -> bool {
    lock.halts_gracefully(triton_vm::prelude::PublicInput::new(kernel.mast_hash().reversed().values().to_vec()))
}

/// Look for the vault's coin in a node's answer. Answers as a wallet's own scan does.
pub fn scan_blocks(coin: &Coin, blocks: Vec<RpcWalletBlock>, expectation: &chain::Expectation) -> Result<ScanResult> {
    let blocks = chain::hashed(blocks);
    chain::check(coin.network, &blocks, expectation)?;
    let utxo = &coin.utxo;
    let wanted = coin.addition_record();
    let mut scanned = Vec::new();
    for (hash, kernel) in blocks {
        let height: u64 = kernel.header.height.into();
        let records = kernel.all_addition_records(hash).map_err(|e| anyhow!("block {height} has invalid guesser fee records: {e:?}"))?;
        let before = kernel.body.num_aocl_leafs_prior();
        let timestamp_ms = kernel.header.timestamp.0.value();
        let incoming = records
            .iter()
            .enumerate()
            .filter(|(_, record)| **record == wanted)
            .map(|(i, record)| {
                let aocl_index = before + i as u64;
                StoredUtxo {
                    hash: coin_key(Tip5::hash(utxo), aocl_index),
                    commitment: record.canonical_commitment.to_hex(),
                    recovery: IncomingUtxoRecoveryData {
                        utxo: utxo.clone(),
                        sender_randomness: coin.sender_randomness,
                        receiver_preimage: coin.receiver_preimage,
                        aocl_index,
                    },
                    amount_nau: amount::to_nau_string(coin.amount),
                    amount: amount::format(coin.amount),
                    key_kind: KeyKind::Generation,
                    key_index: 0,
                    release_date_ms: None,
                    confirmed_height: height,
                    confirmed_block: hash.to_hex(),
                    confirmed_timestamp_ms: timestamp_ms,
                    own_build_height: None,
                }
            })
            .collect();
        scanned.push(ScannedBlock {
            height,
            hash: hash.to_hex(),
            prev_hash: kernel.header.prev_block_digest.to_hex(),
            timestamp_ms,
            incoming,
            spent: Vec::new(),
            seen: Vec::new(),
            difficulty: None,
            cumulative_pow: None,
        });
    }
    Ok(ScanResult { blocks: scanned, next_key_indices: NextKeyIndices::default() })
}

#[cfg(test)]
mod tests {
    use neptune_consensus::transaction::transaction_kernel::TransactionKernelProxy;
    use neptune_primitives::timestamp::Timestamp;
    use num_traits::Zero;

    use super::*;

    const DATE: u64 = 1_900_000_000_000;

    fn wallet() -> Account {
        Account::from_phrase(&Account::generate_phrase(), Network::RegTest).unwrap()
    }

    fn at(time: u64) -> TransactionKernel {
        TransactionKernelProxy {
            inputs: vec![],
            outputs: vec![],
            announcements: vec![Announcement::new(vec![rand::rng().random()])],
            fee: NativeCurrencyAmount::zero(),
            coinbase: None,
            timestamp: Timestamp(bfe(time)),
            mutator_set_hash: rand::rng().random(),
            merge_bit: false,
        }
        .into_kernel()
    }

    struct Made {
        owner: Account,
        vault: Code,
        heir: Code,
    }

    fn made() -> Made {
        let owner = wallet();
        let new = new_vault(&owner, DATE, amount::parse("12.5").unwrap(), 40).unwrap();
        Made { vault: Code::parse(&new.vault).unwrap(), heir: Code::parse(&new.heir).unwrap(), owner }
    }

    fn opens(code: &Code, account: &Account, time: u64) -> bool {
        let kernel = at(time);
        accepts(&code.opener(account).unwrap().open(code.terms(), &kernel), &kernel)
    }

    #[test]
    fn the_owner_can_take_it_back_at_any_time() {
        let made = made();
        for time in [1, DATE - 1, DATE, DATE + 1, DATE * 2] {
            assert!(opens(&made.vault, &made.owner, time), "at {time}");
        }
    }

    #[test]
    fn the_heir_is_refused_before_the_date() {
        let made = made();
        for time in [0, 1, DATE / 2, DATE - 86_400_000, DATE - 1] {
            assert!(!opens(&made.heir, &wallet(), time), "at {time}");
        }
    }

    #[test]
    fn the_heir_can_take_it_from_the_date_on() {
        let made = made();
        for time in [DATE, DATE + 1, DATE + 86_400_000, DATE * 100, DATE_LIMIT - 1] {
            assert!(opens(&made.heir, &wallet(), time), "at {time}");
        }
    }

    #[test]
    fn a_stranger_is_always_refused() {
        let made = made();
        let terms = made.vault.terms();
        for time in [1, DATE - 1, DATE, DATE + 1] {
            let kernel = at(time);
            for _ in 0..3 {
                let guess: Digest = rand::rng().random();
                assert!(!accepts(&Opener::Owner(guess).open(terms, &kernel), &kernel));
                assert!(!accepts(&Opener::Heir(guess).open(terms, &kernel), &kernel));
            }
            // What is in the open, or in the code that pays the vault, opens nothing.
            for known in [terms.owner, terms.heir, terms.find, terms.receiver_preimage(), terms.sender_randomness()] {
                assert!(!accepts(&Opener::Owner(known).open(terms, &kernel), &kernel));
                assert!(!accepts(&Opener::Heir(known).open(terms, &kernel), &kernel));
            }
        }
        // Nor does another wallet's seed phrase, even with the vault's code.
        assert!(made.vault.opener(&wallet()).is_err());
    }

    /// The heir's secret must not open the owner's way, which has no date.
    #[test]
    fn neither_secret_opens_the_other_way() {
        let made = made();
        let terms = made.vault.terms();
        let Opener::Owner(owner) = made.vault.opener(&made.owner).unwrap() else { panic!() };
        let Opener::Heir(heir) = made.heir.opener(&made.owner).unwrap() else { panic!() };
        for time in [DATE - 1, DATE + 1] {
            let kernel = at(time);
            assert!(!accepts(&Opener::Owner(heir).open(terms, &kernel), &kernel));
            assert!(!accepts(&Opener::Heir(owner).open(terms, &kernel), &kernel));
        }
    }

    /// The heir says it is later than the transaction says: with a made-up
    /// time, another transaction's proof of its time, or a time that wraps.
    #[test]
    fn the_heir_cannot_lie_about_the_time() {
        let made = made();
        let terms = made.heir.terms();
        let Opener::Heir(secret) = made.heir.opener(&made.owner).unwrap() else { panic!() };
        let early = at(DATE - 1);
        let late = at(DATE + 1);
        let with = |time: BFieldElement, path: Vec<Digest>| {
            let tokens = [vec![bfe(1)], secret.reversed().values().to_vec(), vec![time]].concat();
            LockScriptAndWitness::new_with_nondeterminism(terms.program(), NonDeterminism::new(tokens).with_digests(path))
        };
        let own_path = early.mast_path(TransactionKernelField::Timestamp);
        let other_path = late.mast_path(TransactionKernelField::Timestamp);
        assert!(accepts(&with(late.timestamp.0, other_path.clone()), &late));
        for time in [late.timestamp.0, bfe(DATE), -bfe(1), bfe(DATE_LIMIT), bfe(u64::from(u32::MAX) << 32)] {
            assert!(!accepts(&with(time, own_path.clone()), &early));
            assert!(!accepts(&with(time, other_path.clone()), &early));
        }
        // Another field of the transaction cannot pass for its time either.
        for field in [TransactionKernelField::Fee, TransactionKernelField::MergeBit, TransactionKernelField::Inputs] {
            assert!(!accepts(&with(late.timestamp.0, early.mast_path(field)), &early));
        }
        // A transaction whose own time is past the limit is refused, not wrapped around.
        for time in [DATE_LIMIT, DATE_LIMIT + DATE, BFieldElement::P - 1] {
            assert!(!opens(&made.heir, &made.owner, time), "at {time}");
        }
    }

    #[test]
    fn a_vault_opens_no_other_vault() {
        let (one, other) = (made(), made());
        let kernel = at(DATE + 1);
        assert_ne!(one.vault.terms().program().hash(), other.vault.terms().program().hash());
        assert!(!accepts(&one.heir.opener(&one.owner).unwrap().open(other.vault.terms(), &kernel), &kernel));
        assert!(!accepts(&one.vault.opener(&one.owner).unwrap().open(other.vault.terms(), &kernel), &kernel));
    }

    #[test]
    fn codes_read_back_and_agree() {
        let made = made();
        assert_eq!(made.vault.terms(), made.heir.terms());
        assert_eq!(made.vault.terms().utxo(), made.heir.terms().utxo());
        assert_eq!(amount::format(made.heir.terms().amount), "12.5");
        let Code::Heir(key) = made.heir else { panic!() };
        assert_eq!(key.height, 40);
        // One wrong character is caught, never read as another vault.
        let text = key.to_string();
        for (i, c) in text.char_indices().skip(HEIR_PREFIX.len()).filter(|(i, _)| i % 7 == 0) {
            if c == ':' {
                continue;
            }
            let other = if c == '1' { '2' } else { '1' };
            let mut wrong = text.clone();
            wrong.replace_range(i..i + 1, &other.to_string());
            assert!(Code::parse(&wrong).is_err(), "at {i}");
        }
        assert!(Code::parse(&text[..text.len() - 5]).is_err());
    }

    /// The lock is the script's hash. If this changes, vaults already paid would need the old script.
    #[test]
    fn the_script_stays_the_same() {
        let same = |n| Terms {
            network: Network::RegTest,
            date_ms: DATE,
            amount: amount::parse("1").unwrap(),
            owner: drawn(Digest::default(), n),
            heir: drawn(Digest::default(), n + 1),
            find: drawn(Digest::default(), n + 2),
        };
        assert_eq!(same(1).program().hash().to_hex(), "e4665a9d926635a3ffa709c125b7f198040b60af207859e4718cb41f5120093de06dcfe1b088a206");
    }

    #[test]
    fn only_a_trial_of_real_money_yet() {
        let made = made();
        assert!(made.vault.terms().payable(Network::RegTest).is_ok());
        assert!(made.vault.terms().payable(Network::Main).is_err());
        let main = |amount: &str| Terms { network: Network::Main, amount: amount::parse(amount).unwrap(), ..*made.vault.terms() }.payable(Network::Main);
        assert!(main("5").is_ok());
        assert!(main("5.00000001").is_err());
    }
}
