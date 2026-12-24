//! A shared vault: one coin that several people hold together, of whom some
//! number must agree before it moves (2 of 3, say). Nobody hands a secret to
//! anybody: each signs where the money goes, with a key only their own seed
//! phrase gives.
//!
//! Neptune's locks are programs, and what a program can check cheaply is
//! Tip5 hashes, so the signatures are hash-based ones: Winternitz one-time
//! signatures. The message, 256 bits, is written in 64 digits of 0 to 15,
//! and a check of 3 more. For each digit d the signer gives a secret hashed
//! d times; whoever checks hashes it 15-d times more and must land on the
//! public value. Forging needs a step back down a hash chain somewhere: the
//! check digits fall when any digit rises.
//!
//! One key must sign one message only. So a member's public key is the root
//! of a tree over 1,024 such keys. The app writes down which it has used and
//! passes those over, and draws the next so that even without the notes a
//! second use is unlikely.
//!
//! What is signed is the outputs and the fee, not the whole transaction: the
//! rest changes with every block, and people take longer than a block to
//! agree. With one coin in and one output, that is where all the money goes.
//! Not covered: the notice that tells the receiver of the coin, which the
//! last member to build the transaction could leave out. The coin would
//! still be the receiver's, who can find it with the approval's text.
//!
//! Hardly for real money yet: on the main network `payable` refuses more than
//! a small trial until people other than its authors have read this.

use anyhow::anyhow;
use anyhow::bail;
use anyhow::Context;
use anyhow::Result;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine as _;
use itertools::Itertools;
use neptune_consensus::transaction::lock_script::LockScriptAndWitness;
use neptune_consensus::transaction::transaction_kernel::TransactionKernel;
use neptune_consensus::transaction::transaction_kernel::TransactionKernelField;
use neptune_consensus::transaction::utxo::Utxo;
use neptune_consensus::type_scripts::native_currency_amount::NativeCurrencyAmount;
use neptune_mutator_set::commit;
use neptune_primitives::mast_hash::MastHash;
use neptune_primitives::network::Network;
use neptune_wallet::tasm_lib::prelude::Digest;
use neptune_wallet::tasm_lib::prelude::Tip5;
use neptune_wallet::tasm_lib::triton_vm::prelude::triton_asm;
use neptune_wallet::tasm_lib::triton_vm::prelude::triton_instr;
use neptune_wallet::tasm_lib::triton_vm::prelude::BFieldElement;
use neptune_wallet::tasm_lib::triton_vm::prelude::LabelledInstruction;
use neptune_wallet::tasm_lib::triton_vm::prelude::NonDeterminism;
use neptune_wallet::tasm_lib::triton_vm::prelude::Program;
use neptune_wallet::tasm_lib::twenty_first::math::bfield_codec::BFieldCodec;
use num_traits::CheckedSub;
use rand::RngExt;
use serde::Deserialize;
use serde::Serialize;

use crate::account::parse_recipient;
use crate::account::Account;
use crate::amount;
use crate::heir::accepts;
use crate::heir::bfe;
use crate::heir::checked;
use crate::heir::digest;
use crate::heir::drawn;
use crate::heir::split_check;
use crate::heir::trial;
use crate::heir::Coin;

/// Digits of the message, and of the check behind them.
const MESSAGE_DIGITS: usize = 64;
const CHECK_DIGITS: usize = 3;
const DIGITS: usize = MESSAGE_DIGITS + CHECK_DIGITS;
/// Hashes in a whole chain: the largest digit.
const CHAIN: u64 = 15;
/// One-time keys under each member's root: 2 to this power. Which one signs
/// is drawn from the payment by a secret of the member's, so that a wallet
/// that lost its notes (restored from its words, say) still hardly ever
/// uses one twice: 1 in 1,024 for two payments.
const TREE_HEIGHT: u32 = 10;
pub const KEYS: u64 = 1 << TREE_HEIGHT;
pub const MAX_MEMBERS: usize = 8;

/// The members' secrets are drawn from the seed phrase the way sender
/// randomness is, from a block height no chain reaches on.
const MEMBER_HEIGHT: u64 = 0xabb0_5500_0000;
const NONCE_HEIGHT: u64 = MEMBER_HEIGHT - 1;
const CHOICE_HEIGHT: u64 = MEMBER_HEIGHT - 100_000;

/// A nonce its own wallet knows again: two random numbers, and three drawn
/// from them by the seed phrase.
fn nonce_of(account: &Account, random: [BFieldElement; 2]) -> Digest {
    let [a, b] = random;
    let seed = Digest::new([a, b, bfe(0), bfe(0), bfe(0)]);
    let [c, d, e, ..] = account.entropy().generate_sender_randomness(NONCE_HEIGHT.into(), seed).values();
    Digest::new([a, b, c, d, e])
}

/// The number goes up whenever the lock or the keys change: a code of an older
/// kind names a coin that this version would neither find nor open.
pub const KEY_PREFIX: &str = "abyss-key:2:";
pub const SHARED_PREFIX: &str = "abyss-shared:2:";
pub const SPEND_PREFIX: &str = "abyss-approve:2:";

fn hashed(mut value: Digest, times: u64) -> Digest {
    for _ in 0..times {
        value = value.hash();
    }
    value
}

/// The digits a message is signed by, the check's behind them.
fn digits(message: Digest) -> Vec<u64> {
    let mut digits = Vec::with_capacity(DIGITS);
    for element in &message.values()[..4] {
        // As `split` leaves them: the low half first.
        let value = element.value();
        for half in [value & 0xffff_ffff, value >> 32] {
            digits.extend((0..8).map(|i| (half >> (4 * i)) & 15));
        }
    }
    let mut check: u64 = digits.iter().map(|d| CHAIN - d).sum();
    for _ in 0..CHECK_DIGITS {
        digits.push(check & 15);
        check >>= 4;
    }
    digits
}

/// One value for the ends of all chains.
fn folded(ends: impl Iterator<Item = Digest>) -> Digest {
    ends.fold(Digest::default(), |sum, end| Tip5::hash_pair(end, sum))
}

/// What the lock reads of a transaction: the hashes of its outputs and its fee.
fn leaf(kernel: &TransactionKernel, field: TransactionKernelField) -> Digest {
    Tip5::hash_varlen(&kernel.mast_sequences()[field as usize])
}

fn message_of(outputs: Digest, fee: Digest) -> Digest {
    Tip5::hash_pair(outputs, fee)
}

/// One member's part in one vault: what the others are given.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Member {
    root: Digest,
    /// Says to this member's wallet which secrets it was made from (nonce_of). Public.
    nonce: Digest,
}

struct Secrets<'a> {
    account: &'a Account,
    nonce: Digest,
}

impl Secrets<'_> {
    fn part(&self, one: u64, digit: usize) -> Digest {
        let height = MEMBER_HEIGHT + one * 1000 + digit as u64;
        self.account.entropy().generate_sender_randomness(height.into(), self.nonce)
    }

    fn one_time_key(&self, one: u64) -> Digest {
        folded((0..DIGITS).map(|i| hashed(self.part(one, i), CHAIN)))
    }

    /// The tree over the one-time keys, from its root at 1; its leaves are the second half.
    fn tree(&self) -> Vec<Digest> {
        let mut nodes = vec![Digest::default(); 2 * KEYS as usize];
        for one in 0..KEYS {
            nodes[(KEYS + one) as usize] = self.one_time_key(one);
        }
        for i in (1..KEYS as usize).rev() {
            nodes[i] = Tip5::hash_pair(nodes[2 * i], nodes[2 * i + 1]);
        }
        nodes
    }
}

impl Member {
    fn made(account: &Account, nonce: Digest) -> Self {
        Self { root: Secrets { account, nonce }.tree()[1], nonce }
    }

    /// A new part for `account`: `abyss-key:2:<network>:<root>:<nonce>:<check>`.
    pub fn new(account: &Account) -> String {
        let member = Self::made(account, nonce_of(account, rand::rng().random()));
        checked(format!("{KEY_PREFIX}{}:{}:{}", account.network(), member.root.to_hex(), member.nonce.to_hex()))
    }

    fn parse(text: &str, network: Network) -> Result<Self> {
        let Some(rest) = text.trim().strip_prefix(KEY_PREFIX) else {
            bail!("this is not a member's key for a shared vault");
        };
        split_check(text.trim())?;
        let [on, root, nonce, _] = rest.split(':').collect_vec()[..] else {
            bail!("this code is damaged or cut short");
        };
        if on.parse::<Network>().ok() != Some(network) {
            bail!("this key is for another network");
        }
        Ok(Self { root: digest(root)?, nonce: digest(nonce)? })
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Vault {
    pub network: Network,
    /// The chain's height when it was made.
    pub height: u64,
    pub need: usize,
    pub amount: NativeCurrencyAmount,
    find: Digest,
    members: Vec<Member>,
}

impl std::fmt::Display for Vault {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let members = self.members.iter().map(|m| format!("{}.{}", m.root.to_hex(), m.nonce.to_hex())).join(",");
        let nau = amount::to_nau_string(self.amount);
        f.write_str(&checked(format!("{SHARED_PREFIX}{}:{}:{}:{nau}:{}:{members}", self.network, self.height, self.need, self.find.to_hex())))
    }
}

impl Vault {
    pub fn new(network: Network, need: usize, amount: NativeCurrencyAmount, height: u64, keys: &[String]) -> Result<Self> {
        let members = keys.iter().map(|key| Member::parse(key, network)).collect::<Result<Vec<_>>>()?;
        let vault = Self { network, height, need, amount, find: rand::rng().random(), members };
        vault.check()?;
        Ok(vault)
    }

    fn check(&self) -> Result<()> {
        if self.members.len() < 2 || self.members.len() > MAX_MEMBERS || self.need < 2 || self.need > self.members.len() {
            bail!("a shared vault has 2 to {MAX_MEMBERS} members, of whom 2 or more must agree");
        }
        if !self.members.iter().map(|m| m.root).all_unique() {
            bail!("The same key is here twice. Each member gives a key of their own.");
        }
        if !self.amount.is_positive() {
            bail!("the amount must be more than zero");
        }
        Ok(())
    }

    pub fn parse(text: &str) -> Result<Self> {
        let text = text.trim();
        let Some(rest) = text.strip_prefix(SHARED_PREFIX) else {
            bail!("this is not the code of a shared vault");
        };
        split_check(text)?;
        let [network, height, need, nau, find, members, _] = rest.split(':').collect_vec()[..] else {
            bail!("this code is damaged or cut short");
        };
        let members = members
            .split(',')
            .map(|m| {
                let (root, nonce) = m.split_once('.').context("this code is damaged")?;
                Ok(Member { root: digest(root)?, nonce: digest(nonce)? })
            })
            .collect::<Result<Vec<_>>>()?;
        let vault = Self {
            network: network.parse().map_err(|_| anyhow!("this code is damaged"))?,
            height: height.parse().context("this code is damaged")?,
            need: need.parse().context("this code is damaged")?,
            amount: amount::from_nau_string(nau).context("this code is damaged")?,
            find: digest(find)?,
            members,
        };
        vault.check()?;
        Ok(vault)
    }

    pub fn payable(&self, network: Network) -> Result<()> {
        if self.network != network {
            bail!("this vault is on another network");
        }
        trial(network, self.amount)
    }

    /// Which member `account` is, or None. Whoever made the vault could have
    /// put a member's name on a lock of their own: that is an error.
    pub fn place(&self, account: &Account) -> Result<Option<usize>> {
        let known = |nonce: Digest| {
            let [a, b, ..] = nonce.values();
            nonce_of(account, [a, b]) == nonce
        };
        let Some(place) = self.members.iter().position(|m| known(m.nonce)) else {
            return Ok(None);
        };
        if Member::made(account, self.members[place].nonce) != self.members[place] {
            bail!("This vault carries your key with another lock behind it, so you could not open it. Do not trust whoever made it.");
        }
        Ok(Some(place))
    }

    /// The rule, as the network runs it.
    ///
    /// 1. The hashes of the transaction's outputs and fee are shown, each
    ///    with its place in the tree the transaction is identified by.
    /// 2. Their common hash is written out in digits, with the check.
    /// 3. For each member in turn: whether they signed, and the signature.
    /// 4. As many must have signed as were agreed on. Each member is asked
    ///    about once, so nobody counts twice.
    pub fn program(&self) -> Program {
        // Where things are kept: a digit to a cell, then the hash of the outputs.
        const OUTPUTS: usize = 100;
        let shown = |field: TransactionKernelField| {
            let node = 8 + field as u64;
            triton_asm!(
                // _ [transaction]
                divine 5
                dup 4 dup 4 dup 4 dup 4 dup 4
                push {node}
                place 5
                merkle_step
                merkle_step
                merkle_step
                pick 5
                push 1
                eq
                assert
                // _ [transaction] [leaf] [root]
                dup 14 dup 14 dup 14 dup 14 dup 14
                assert_vector
                pop 5
                // _ [transaction] [leaf]
            )
        };
        let outputs = shown(TransactionKernelField::Outputs);
        let fee = shown(TransactionKernelField::Fee);

        let nibbles = |first: usize, count: usize| -> Vec<LabelledInstruction> {
            // _ number, its lowest digit first
            (first..first + count)
                .flat_map(|cell| {
                    triton_asm!(
                        push 16
                        swap 1
                        div_mod
                        push {cell}
                        write_mem 1
                        pop 1
                    )
                })
                .chain(triton_asm!(pop 1))
                .collect()
        };
        let message = (0..4)
            .flat_map(|i| {
                let low = nibbles(16 * i, 8);
                let high = nibbles(16 * i + 8, 8);
                triton_asm!(
                    split
                    {&low}
                    {&high}
                )
            })
            .collect_vec();
        let sum = (0..MESSAGE_DIGITS)
            .flat_map(|cell| {
                triton_asm!(
                    push {cell}
                    read_mem 1
                    pop 1
                    push -1
                    mul
                    addi {CHAIN}
                    add
                )
            })
            .collect_vec();
        let check = nibbles(MESSAGE_DIGITS, CHECK_DIGITS);

        let asked = self
            .members
            .iter()
            .flat_map(|member| {
                let root = member.root.values().iter().rev().map(|e| triton_instr!(push e.value())).collect_vec();
                triton_asm!(
                    // _ count
                    {&root}
                    divine 1
                    skiz
                        call signed
                    pop 5
                )
            })
            .collect_vec();
        let chains = (0..DIGITS)
            .flat_map(|cell| {
                triton_asm!(
                    // _ [sum]
                    push {cell}
                    read_mem 1
                    pop 1
                    push -1
                    mul
                    addi {CHAIN}
                    divine 5
                    call go_on
                    pick 5
                    pop 1
                    // _ [sum] [end]
                    hash
                )
            })
            .collect_vec();

        let climb = (0..TREE_HEIGHT).flat_map(|_| triton_asm!(merkle_step)).collect_vec();

        Program::new(&triton_asm!(
                read_io 5
                {&outputs}
                push {OUTPUTS}
                write_mem 5
                pop 1
                // _ [transaction]
                {&fee}
                push {OUTPUTS + 4}
                read_mem 5
                pop 1
                // _ [transaction] [fee] [outputs]
                hash
                // _ [transaction] [message]
                {&message}
                pop 1
                push 0
                {&sum}
                {&check}

                push 0
                {&asked}
                // _ count
                push {self.need}
                eq
                assert
                halt

            // BEFORE: _ count [root]
            // AFTER:  _ (count + 1) [root]
            signed:
                // which of the member's one-time keys, as its place in the tree
                divine 1
                push 0 push 0 push 0 push 0 push 0
                {&chains}
                // _ count [root] place [key]
                {&climb}
                pick 5
                push 1
                eq
                assert
                // _ count [root] [root]
                assert_vector
                // _ count [root]
                pick 5
                addi 1
                place 5
                return

            // BEFORE: _ n [value]
            // AFTER:  _ 0 [value hashed n times]
            go_on:
                dup 5
                push 0
                eq
                skiz
                    return
                push 0 push 0 push 0 push 0 push 0
                pick 9 pick 9 pick 9 pick 9 pick 9
                hash
                pick 5
                addi -1
                place 5
                recurse
        ))
    }

    pub fn coin(&self) -> Coin {
        Coin {
            network: self.network,
            amount: self.amount,
            utxo: Utxo::new_native_currency(self.program().hash(), self.amount),
            sender_randomness: drawn(self.find, 2),
            receiver_preimage: drawn(self.find, 1),
            mark: drawn(self.find, 3),
        }
    }
}

/// One member's signature.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
struct Signature {
    member: usize,
    one: u64,
    /// Its values, 40 bytes each, in base64.
    parts: String,
    /// The one-time keys' tree, from the signed one's neighbour up.
    path: Vec<Digest>,
}

impl Signature {
    fn values(&self) -> Result<Vec<Digest>> {
        let bytes = URL_SAFE_NO_PAD.decode(&self.parts).context("this approval is damaged")?;
        if bytes.len() != DIGITS * 40 || self.path.len() != TREE_HEIGHT as usize || self.one >= KEYS {
            bail!("this approval is damaged");
        }
        bytes.chunks(40).map(|chunk| digest(&hex::encode(chunk))).collect()
    }

    fn holds(&self, root: Digest, message: Digest) -> bool {
        let Ok(values) = self.values() else { return false };
        let key = folded(values.into_iter().zip(digits(message)).map(|(value, d)| hashed(value, CHAIN - d)));
        let mut place = KEYS + self.one;
        let mut node = key;
        for beside in &self.path {
            node = if place % 2 == 0 { Tip5::hash_pair(node, *beside) } else { Tip5::hash_pair(*beside, node) };
            place /= 2;
        }
        node == root
    }
}

#[derive(Serialize, Deserialize)]
struct SpendText {
    vault: String,
    to: String,
    fee: String,
    signed: Vec<Signature>,
}

/// Where the money of a vault is to go, and who has signed that.
#[derive(Clone, Debug)]
pub struct Spend {
    pub vault: Vault,
    pub to: String,
    pub fee: NativeCurrencyAmount,
    signed: Vec<Signature>,
}

impl std::fmt::Display for Spend {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let text = SpendText { vault: self.vault.to_string(), to: self.to.clone(), fee: amount::to_nau_string(self.fee), signed: self.signed.clone() };
        let json = serde_json::to_vec(&text).map_err(|_| std::fmt::Error)?;
        f.write_str(&checked(format!("{SPEND_PREFIX}{}", URL_SAFE_NO_PAD.encode(json))))
    }
}

/// What a person is shown of an approval before adding theirs.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Shown {
    pub vault: String,
    pub network: String,
    pub height: u64,
    pub need: usize,
    pub of: usize,
    pub amount_nau: String,
    pub to: Option<String>,
    pub fee_nau: Option<String>,
    /// Who signed, by their place among the members.
    pub signed: Vec<usize>,
    /// This wallet's place, when it is a member.
    pub mine: Option<usize>,
}

impl Spend {
    pub fn new(vault: Vault, to: &str, fee: NativeCurrencyAmount) -> Result<Self> {
        let spend = Self { vault, to: to.trim().to_string(), fee, signed: Vec::new() };
        spend.output()?;
        Ok(spend)
    }

    /// Every signature is checked as it is read: a wrong one is no approval.
    pub fn parse(text: &str) -> Result<Self> {
        let text = text.trim();
        let Some(rest) = text.strip_prefix(SPEND_PREFIX) else {
            bail!("this is not an approval for a shared vault");
        };
        split_check(text)?;
        let coded = rest.split(':').next().unwrap_or_default();
        let json = URL_SAFE_NO_PAD.decode(coded).context("this approval is damaged")?;
        let read: SpendText = serde_json::from_slice(&json).context("this approval is damaged")?;
        let mut spend = Self::new(Vault::parse(&read.vault)?, &read.to, amount::from_nau_string(&read.fee).context("this approval is damaged")?)?;
        let message = spend.message()?;
        for signature in read.signed {
            let member = spend.vault.members.get(signature.member).context("this approval is damaged")?;
            if !signature.holds(member.root, message) || spend.signed.iter().any(|s| s.member == signature.member) {
                bail!("One of the approvals in this text is wrong. Do not trust it.");
            }
            spend.signed.push(signature);
        }
        Ok(spend)
    }

    pub fn paid(&self) -> Result<NativeCurrencyAmount> {
        self.vault
            .amount
            .checked_sub(&self.fee)
            .filter(|paid| paid.is_positive() && !self.fee.is_negative())
            .ok_or_else(|| anyhow!("the vault holds less than the fee"))
    }

    /// The output's randomness: every member must arrive at the same output.
    pub fn output_randomness(&self) -> Digest {
        let fee = Tip5::hash_varlen(&self.fee.encode());
        Tip5::hash_pair(drawn(self.vault.find, 4), fee)
    }

    fn output(&self) -> Result<neptune_mutator_set::addition_record::AdditionRecord> {
        let to = parse_recipient(&self.to, self.vault.network)?;
        let utxo = Utxo::new_native_currency(to.lock_script_hash(), self.paid()?);
        Ok(commit(Tip5::hash(&utxo), self.output_randomness(), to.privacy_digest()))
    }

    fn message(&self) -> Result<Digest> {
        let outputs = Tip5::hash_varlen(&vec![self.output()?].encode());
        Ok(message_of(outputs, Tip5::hash_varlen(&self.fee.encode())))
    }

    /// Which of this wallet's one-time keys signs this payment: drawn by a
    /// secret, so nobody can look for a payment that hits a used one.
    pub fn choose(&self, account: &Account, used: &[u64]) -> Result<u64> {
        let message = self.message()?;
        (0..10_000)
            .map(|n| account.entropy().generate_sender_randomness((CHOICE_HEIGHT + n).into(), message).values()[0].value() % KEYS)
            .find(|one| !used.contains(one))
            .context("This wallet can approve no more payments from this vault.")
    }

    /// Add this wallet's signature, by its one-time key number `one`. The
    /// caller has written down that this key is now used.
    pub fn approve(mut self, account: &Account, one: u64) -> Result<Self> {
        if one >= KEYS {
            bail!("no such one-time key");
        }
        let Some(member) = self.vault.place(account)? else {
            bail!("This wallet is not a member of this vault.");
        };
        if self.signed.iter().any(|s| s.member == member) {
            bail!("This wallet has already approved this payment.");
        }
        let message = self.message()?;
        let secrets = Secrets { account, nonce: self.vault.members[member].nonce };
        let mut bytes = Vec::with_capacity(DIGITS * 40);
        for (i, d) in digits(message).into_iter().enumerate() {
            bytes.extend(hex::decode(hashed(secrets.part(one, i), d).to_hex()).context("signature")?);
        }
        let tree = secrets.tree();
        let place = (KEYS + one) as usize;
        let path = (0..TREE_HEIGHT).map(|up| tree[(place >> up) ^ 1]).collect();
        let signature = Signature { member, one, parts: URL_SAFE_NO_PAD.encode(bytes), path };
        if !signature.holds(self.vault.members[member].root, message) {
            bail!("the signature did not come out right");
        }
        self.signed.push(signature);
        self.signed.sort_by_key(|s| s.member);
        Ok(self)
    }

    fn witness(&self, kernel: &TransactionKernel) -> Result<LockScriptAndWitness> {
        let mut tokens = vec![];
        let mut paths = vec![];
        for field in [TransactionKernelField::Outputs, TransactionKernelField::Fee] {
            tokens.extend(leaf(kernel, field).reversed().values());
            paths.extend(kernel.mast_path(field));
        }
        for member in 0..self.vault.members.len() {
            // No more than are needed: the lock wants that number exactly.
            let Some(signature) = self.signed.iter().take(self.vault.need).find(|s| s.member == member) else {
                tokens.push(bfe(0));
                continue;
            };
            tokens.push(bfe(1));
            tokens.push(bfe(KEYS + signature.one));
            for value in signature.values()? {
                tokens.extend(value.reversed().values());
            }
            paths.extend(signature.path.iter().copied());
        }
        Ok(LockScriptAndWitness::new_with_nondeterminism(self.vault.program(), NonDeterminism::new(tokens).with_digests(paths)))
    }

    /// The lock with its signatures, run here first.
    pub fn opened(&self, kernel: &TransactionKernel) -> Result<LockScriptAndWitness> {
        if self.signed.len() < self.vault.need {
            bail!("{} of {} approvals are here: at least one more person must approve.", self.signed.len(), self.vault.need);
        }
        let lock = self.witness(kernel)?;
        if !accepts(&lock, kernel) {
            bail!("The vault did not open. Nothing was sent.");
        }
        Ok(lock)
    }
}

/// What a vault's code or an approval says, for the screen.
pub fn show(text: &str, account: &Account) -> Result<Shown> {
    let (vault, spend) = if text.trim().starts_with(SPEND_PREFIX) {
        let spend = Spend::parse(text)?;
        (spend.vault.clone(), Some(spend))
    } else {
        (Vault::parse(text)?, None)
    };
    Ok(Shown {
        vault: vault.to_string(),
        network: vault.network.to_string(),
        height: vault.height,
        need: vault.need,
        of: vault.members.len(),
        amount_nau: amount::to_nau_string(vault.amount),
        to: spend.as_ref().map(|s| s.to.clone()),
        fee_nau: spend.as_ref().map(|s| amount::to_nau_string(s.fee)),
        signed: spend.map(|s| s.signed.iter().map(|s| s.member).collect()).unwrap_or_default(),
        mine: vault.place(account)?,
    })
}

#[cfg(test)]
mod tests {
    use neptune_consensus::transaction::transaction_kernel::TransactionKernelProxy;
    use neptune_primitives::timestamp::Timestamp;

    use super::*;
    use crate::account::KeyKind;

    fn wallet() -> Account {
        Account::from_phrase(&Account::generate_phrase(), Network::RegTest).unwrap()
    }

    fn nau(text: &str) -> NativeCurrencyAmount {
        amount::parse(text).unwrap()
    }

    fn vault(need: usize, members: &[Account]) -> Vault {
        let keys = members.iter().map(Member::new).collect_vec();
        Vault::new(Network::RegTest, need, nau("5"), 12, &keys).unwrap()
    }

    fn kernel(outputs: Vec<neptune_mutator_set::addition_record::AdditionRecord>, fee: NativeCurrencyAmount) -> TransactionKernel {
        TransactionKernelProxy {
            inputs: vec![],
            outputs,
            announcements: vec![],
            fee,
            coinbase: None,
            timestamp: Timestamp(bfe(rand::rng().random_range(1..1u64 << 41))),
            mutator_set_hash: rand::rng().random(),
            merge_bit: false,
        }
        .into_kernel()
    }

    fn for_spend(spend: &Spend) -> TransactionKernel {
        kernel(vec![spend.output().unwrap()], spend.fee)
    }

    fn to() -> String {
        wallet().address(KeyKind::Viewing, 0).unwrap()
    }

    fn opens(spend: &Spend, kernel: &TransactionKernel) -> bool {
        accepts(&spend.witness(kernel).unwrap(), kernel)
    }

    #[test]
    fn any_two_of_three_open_it_and_one_does_not() {
        let members = [wallet(), wallet(), wallet()];
        let vault = vault(2, &members);
        for (a, b) in [(0, 1), (0, 2), (2, 1)] {
            let spend = Spend::new(vault.clone(), &to(), nau("0.1")).unwrap();
            assert!(!opens(&spend, &for_spend(&spend)));
            let one = Spend::parse(&spend.approve(&members[a], 0).unwrap().to_string()).unwrap();
            assert!(!opens(&one, &for_spend(&one)));
            assert!(one.opened(&for_spend(&one)).is_err());
            let two = Spend::parse(&one.approve(&members[b], KEYS - 1).unwrap().to_string()).unwrap();
            // On any block: the time and the state of the chain are not signed.
            for _ in 0..3 {
                assert!(opens(&two, &for_spend(&two)));
            }
            println!("an approval by two: {} characters", two.to_string().len());
        }
    }

    #[test]
    fn all_must_agree_when_so_agreed_and_more_than_needed_is_fine() {
        let members = [wallet(), wallet(), wallet()];
        let mut spend = Spend::new(vault(3, &members), &to(), nau("0.1")).unwrap();
        for (i, member) in members.iter().enumerate() {
            assert!(!opens(&spend, &for_spend(&spend)));
            spend = spend.approve(member, i as u64).unwrap();
        }
        assert!(opens(&spend, &for_spend(&spend)));
        let mut spend = Spend::new(vault(2, &members), &to(), nau("0.1")).unwrap();
        for member in &members {
            spend = spend.approve(member, 1).unwrap();
        }
        assert!(opens(&spend, &for_spend(&spend)));
    }

    #[test]
    fn signatures_hold_for_that_payment_only() {
        let members = [wallet(), wallet(), wallet()];
        let vault = vault(2, &members);
        let good = Spend::new(vault.clone(), &to(), nau("0.1")).unwrap().approve(&members[0], 0).unwrap().approve(&members[1], 0).unwrap();
        // Another receiver, another fee, an output more, or none.
        let elsewhere = Spend::new(vault.clone(), &to(), nau("0.1")).unwrap();
        for wrong in [
            for_spend(&elsewhere),
            kernel(vec![good.output().unwrap()], nau("0.2")),
            kernel(vec![good.output().unwrap(), elsewhere.output().unwrap()], good.fee),
            kernel(vec![], good.fee),
        ] {
            assert!(!opens(&good, &wrong));
        }
        // The hashes shown must be the transaction's own.
        let (right, wrong) = (for_spend(&good), for_spend(&elsewhere));
        assert!(!accepts(&good.witness(&right).unwrap(), &wrong));
        // And the signatures do not carry over to another text or vault.
        let moved = Spend { to: elsewhere.to.clone(), ..good.clone() };
        assert!(Spend::parse(&moved.to_string()).is_err());
        let other = Spend { vault: super::tests::vault(2, &members), ..good.clone() };
        assert!(Spend::parse(&other.to_string()).is_err());
        assert!(!opens(&other, &for_spend(&other)));
    }

    #[test]
    fn nobody_counts_twice_and_strangers_do_not_count() {
        let members = [wallet(), wallet(), wallet()];
        let spend = Spend::new(vault(2, &members), &to(), nau("0.1")).unwrap();
        let once = spend.clone().approve(&members[0], 0).unwrap();
        assert!(once.clone().approve(&members[0], 1).is_err());
        assert!(spend.clone().approve(&wallet(), 0).is_err());
        assert!(spend.clone().approve(&members[0], KEYS).is_err());
        // Another's place with one's own signature.
        let mut doubled = once.clone();
        doubled.signed.push(Signature { member: 1, ..once.signed[0].clone() });
        assert!(!opens(&doubled, &for_spend(&doubled)));
        assert!(Spend::parse(&doubled.to_string()).is_err());
        // The same key given in for two members is refused from the start.
        let key = Member::new(&members[0]);
        assert!(Vault::new(Network::RegTest, 2, nau("5"), 1, &[key.clone(), key, Member::new(&members[1])]).is_err());
    }

    /// Any one value of a signature changed, or moved along its chain, and it fails.
    #[test]
    fn a_changed_signature_fails() {
        let members = [wallet(), wallet()];
        let good = Spend::new(vault(2, &members), &to(), nau("0.1")).unwrap().approve(&members[0], 2).unwrap().approve(&members[1], 0).unwrap();
        let kernel = for_spend(&good);
        assert!(opens(&good, &kernel));
        for i in [0, 1, 31, 63, 64, 65, 66] {
            let mut bad = good.clone();
            let mut values = bad.signed[0].values().unwrap();
            values[i] = values[i].hash();
            bad.signed[0].parts = URL_SAFE_NO_PAD.encode(values.iter().flat_map(|v| hex::decode(v.to_hex()).unwrap()).collect_vec());
            assert!(!opens(&bad, &kernel), "value {i}");
            assert!(Spend::parse(&bad.to_string()).is_err(), "value {i}");
        }
        for one in [0, 1, 3] {
            let mut bad = good.clone();
            bad.signed[0].one = one;
            assert!(!opens(&bad, &kernel));
        }
    }

    #[test]
    fn a_used_key_is_passed_over_and_the_choice_is_the_members_own() {
        let members = [wallet(), wallet()];
        let vault = vault(2, &members);
        let spend = Spend::new(vault.clone(), &to(), nau("0.1")).unwrap();
        let one = spend.choose(&members[0], &[]).unwrap();
        assert_eq!(spend.choose(&members[0], &[]).unwrap(), one);
        let next = spend.choose(&members[0], &[one]).unwrap();
        assert_ne!(next, one);
        let drawn: Vec<u64> = (1..40).map(|n| Spend::new(vault.clone(), &spend.to, NativeCurrencyAmount::from_nau(n)).unwrap().choose(&members[0], &[]).unwrap()).collect();
        assert!(drawn.iter().unique().count() > 30);
    }

    /// The real prover, not only a run: what a phone would have to do.
    #[test]
    fn both_kinds_of_lock_can_be_proved() {
        use neptune_wallet::tasm_lib::triton_vm;
        use neptune_wallet::tasm_lib::triton_vm::proof::Claim;
        use neptune_wallet::tasm_lib::triton_vm::stark::Stark;
        let members = [wallet(), wallet(), wallet()];
        let spend = Spend::new(vault(2, &members), &to(), nau("0.1")).unwrap().approve(&members[0], 7).unwrap().approve(&members[2], 9).unwrap();
        let kernel = for_spend(&spend);
        let shared = spend.opened(&kernel).unwrap();
        let new = crate::heir::new_vault(&members[0], 1_000, nau("1"), 1).unwrap();
        let heir = crate::heir::Code::parse(&new.heir).unwrap();
        let heir = heir.opener(&members[1]).unwrap().opened(heir.terms(), &kernel).unwrap();
        for (name, lock) in [("shared, 2 of 3", shared), ("heir", heir)] {
            let started = std::time::Instant::now();
            let claim = Claim::about_program(&lock.program).with_input(kernel.mast_hash().reversed().values().to_vec());
            let proof = triton_vm::prove(Stark::default(), &claim, lock.program.clone(), lock.nondeterminism()).unwrap();
            assert!(triton_vm::verify(Stark::default(), &claim, &proof));
            println!("proved {name} in {:?}, padded height {:?}", started.elapsed(), proof.padded_height());
        }
    }

    /// The program's own reading of digits agrees with `digits`, at the edges too.
    #[test]
    fn digits_add_up() {
        for message in [Digest::default(), Digest::new([bfe(u64::MAX >> 1); 5]), Digest::new([-bfe(1); 5]), rand::rng().random()] {
            let all = digits(message);
            assert_eq!(all.len(), DIGITS);
            assert!(all.iter().all(|d| *d <= CHAIN));
            let check = all[64] + 16 * all[65] + 256 * all[66];
            assert_eq!(check, all[..64].iter().map(|d| CHAIN - d).sum::<u64>());
        }
    }

    /// The lock is this hash. If it changes, vaults already paid can no longer
    /// be opened: raise the number in the codes' prefixes and keep the old program.
    #[test]
    fn the_program_stays_the_same() {
        let member = |n| Member { root: crate::heir::drawn(Digest::default(), n), nonce: Digest::default() };
        let vault = Vault { network: Network::RegTest, height: 1, need: 2, amount: nau("5"), find: Digest::default(), members: vec![member(1), member(2), member(3)] };
        assert_eq!(vault.program().hash().to_hex(), "afde792556605905f9386c3c10dfead39f844ad3a125b6d82effe241618447c5254bbd9666509559");
    }

    #[test]
    fn no_real_money_yet_and_codes_are_checked() {
        let members = [wallet(), wallet()];
        let vault = vault(2, &members);
        assert!(vault.payable(Network::RegTest).is_ok());
        assert!(vault.payable(Network::Main).is_err());
        let main = |amount: &str| Vault { network: Network::Main, amount: nau(amount), ..vault.clone() }.payable(Network::Main);
        assert!(main("5").is_ok());
        assert!(main("6").is_err());
        let text = vault.to_string();
        assert_eq!(Vault::parse(&text).unwrap(), vault);
        assert_eq!(text, text.to_lowercase());
        assert!(Vault::parse(&text.replacen(":2:", ":3:", 1)).is_err());
        assert_eq!((vault.place(&members[1]).unwrap(), vault.place(&wallet()).unwrap()), (Some(1), None));
        // A member's nonce on somebody else's lock is found out.
        let mut fake = vault.clone();
        fake.members[1].root = fake.members[0].root.hash();
        assert!(fake.place(&members[1]).is_err());
    }
}
