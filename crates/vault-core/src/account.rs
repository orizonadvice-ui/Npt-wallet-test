//! Seed, phrase and key derivation.
//!
//! Wraps neptune-wallet so the phrase, the derivation of keys and the bech32m
//! addresses are byte for byte what neptune-core produces.

use anyhow::bail;
use anyhow::Context;
use anyhow::Result;
use neptune_primitives::network::Network;
use neptune_wallet::address::ReceivingAddress;
use neptune_wallet::address::SpendingKey;
use neptune_wallet::secret_key_material::SecretKeyMaterial;
use neptune_wallet::tasm_lib::prelude::Digest;
use neptune_wallet::wallet_entropy::WalletEntropy;
use rand::RngExt;
use serde::Deserialize;
use serde::Serialize;

/// How many keys of each kind beyond the highest used index the wallet
/// gives out as addresses or sends its change to. Well inside
/// `SCAN_LOOKAHEAD`, so a scan reaches what the wallet itself placed with
/// room to spare.
pub const KEY_LOOKAHEAD: u64 = 5;

/// How many keys of each kind beyond the highest used index a scan looks
/// for coins on. Further than `KEY_LOOKAHEAD`: another wallet on the same
/// seed can leave a run of keys unused, and the coins past it are still
/// found.
pub const SCAN_LOOKAHEAD: u64 = 20;

/// How far a rescan looks when asked to look further (see `LookAhead`).
pub const DEEP_SCAN_LOOKAHEAD: u64 = 100;

/// The kinds of key a wallet holds. The first three have addresses the app
/// offers. A symmetric key has none: its "address" is the key itself, a
/// secret that spends. Other wallets send their change to one, so coins on
/// them are found and spent, and none is ever made here.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum KeyKind {
    /// Lattice-based, post-quantum; long addresses, safe to reuse.
    #[default]
    Generation,
    /// Elliptic-curve hybrid; short addresses, meant for a single payer.
    EcHybrid,
    /// Viewing address; whoever holds it can see its incoming payments.
    Viewing,
    /// A secret key with no address to give out.
    Symmetric,
}

impl KeyKind {
    /// Every kind a coin of this wallet can lie on: what a scan tries.
    pub const ALL: [KeyKind; 4] = [KeyKind::Generation, KeyKind::EcHybrid, KeyKind::Viewing, KeyKind::Symmetric];

    /// Parse the serde name (`generation`, `ec_hybrid`, `viewing`, `symmetric`).
    pub fn parse(name: &str) -> Result<Self> {
        Ok(match name {
            "generation" => KeyKind::Generation,
            "ec_hybrid" => KeyKind::EcHybrid,
            "viewing" => KeyKind::Viewing,
            "symmetric" => KeyKind::Symmetric,
            other => bail!("unknown key kind: {other}"),
        })
    }

    fn slot(self) -> usize {
        match self {
            KeyKind::Generation => 0,
            KeyKind::EcHybrid => 1,
            KeyKind::Viewing => 2,
            KeyKind::Symmetric => 3,
        }
    }
}

/// An unlocked account: the wallet entropy plus a cache of derived keys.
///
/// Generation key derivation runs a lattice key generation per key, so keys
/// are derived once and kept for the life of the object.
pub struct Account {
    secret: SecretKeyMaterial,
    entropy: WalletEntropy,
    network: Network,
    /// Derived keys per kind, indexed by derivation index.
    keys: [Vec<SpendingKey>; 4],
}

/// Locking ends the worker that holds this object, which releases all of
/// its memory at once. Overwriting the secrets on the way out is the second
/// line: it covers an account replaced by another in a worker that lives on.
/// Best effort only. The upstream key types are plain data with no wiping
/// of their own, and the derived keys on the heap are freed, not cleared.
impl Drop for Account {
    fn drop(&mut self) {
        let blank = SecretKeyMaterial(neptune_wallet::twenty_first::prelude::XFieldElement::new_const(neptune_wallet::twenty_first::prelude::BFieldElement::new(0)));
        self.secret = blank;
        self.entropy = WalletEntropy::new(blank);
        for keys in &mut self.keys {
            keys.clear();
        }
        // Keep the optimiser from dropping stores to an object about to go.
        std::hint::black_box(&self.secret);
        std::hint::black_box(&self.entropy);
    }
}

impl Account {
    /// A fresh 18-word phrase from the browser's random source.
    pub fn generate_phrase() -> Vec<String> {
        SecretKeyMaterial(rand::rng().random()).to_phrase()
    }

    pub fn from_phrase(words: &[String], network: Network) -> Result<Self> {
        let secret = SecretKeyMaterial::from_phrase(words.iter().map(|w| w.trim()))
            .context("invalid seed phrase")?;
        Ok(Self {
            secret,
            entropy: WalletEntropy::new(secret),
            network,
            keys: Default::default(),
        })
    }

    pub fn phrase(&self) -> Vec<String> {
        self.secret.to_phrase()
    }

    pub fn network(&self) -> Network {
        self.network
    }

    pub fn entropy(&self) -> &WalletEntropy {
        &self.entropy
    }

    fn derive(&self, kind: KeyKind, index: u64) -> SpendingKey {
        match kind {
            KeyKind::Generation => {
                SpendingKey::Generation(self.entropy.nth_generation_spending_key(index))
            }
            KeyKind::EcHybrid => SpendingKey::EcHybrid(self.entropy.nth_ec_hybrid_key(index)),
            KeyKind::Viewing => {
                SpendingKey::ViewingAddressKey(self.entropy.nth_viewing_address_key(index))
            }
            KeyKind::Symmetric => SpendingKey::Symmetric(self.entropy.nth_symmetric_key(index)),
        }
    }

    /// Derive keys of `kind` up to and including `max_index`.
    pub fn ensure_keys(&mut self, kind: KeyKind, max_index: u64) {
        while (self.keys[kind.slot()].len() as u64) <= max_index {
            let index = self.keys[kind.slot()].len() as u64;
            let key = self.derive(kind, index);
            self.keys[kind.slot()].push(key);
        }
    }

    pub fn key(&mut self, kind: KeyKind, index: u64) -> &SpendingKey {
        self.ensure_keys(kind, index);
        &self.keys[kind.slot()][index as usize]
    }

    /// All keys of `kind` with index at most `max_index`, in index order.
    pub fn keys_up_to(&mut self, kind: KeyKind, max_index: u64) -> Vec<SpendingKey> {
        self.ensure_keys(kind, max_index);
        self.keys[kind.slot()][..=max_index as usize].to_vec()
    }

    /// The receiving address of the nth key of `kind`, bech32m for the
    /// account's network. A symmetric key has none to give out.
    pub fn address(&mut self, kind: KeyKind, index: u64) -> Result<String> {
        if kind == KeyKind::Symmetric {
            bail!("a symmetric key is a secret and has no address");
        }
        let network = self.network;
        self.key(kind, index).to_address().to_bech32m(network)
    }

    /// What another wallet needs to watch the nth address of `kind`. A
    /// symmetric key has no viewing key apart from itself.
    pub fn watch_access(&mut self, kind: KeyKind, index: u64) -> Result<WatchAccess> {
        if kind == KeyKind::Symmetric {
            bail!("a symmetric key is a secret and has no viewing key");
        }
        let network = self.network;
        let key = self.key(kind, index);
        Ok(WatchAccess {
            viewing_key: key.to_viewing_key_bech32m(network)?,
            receiver_preimage: key.privacy_preimage().to_hex(),
        })
    }

    /// Kind and index of the derived key whose lock script hash matches, if any.
    pub fn key_for_lock_script_hash(&self, lock_script_hash: Digest) -> Option<(KeyKind, u64)> {
        KeyKind::ALL.into_iter().find_map(|kind| {
            self.keys[kind.slot()]
                .iter()
                .position(|k| k.lock_script_hash() == lock_script_hash)
                .map(|i| (kind, i as u64))
        })
    }

    pub fn parse_address(&self, encoded: &str) -> Result<ReceivingAddress> {
        parse_recipient(encoded, self.network)
    }
}

/// The two texts a watch-only wallet asks for. Whoever holds the viewing
/// key (bech32m) reads every payment made to its address; with the receiver
/// preimage (hex) they also see when those coins are spent. Neither spends.
/// A viewing address is its own viewing key.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WatchAccess {
    pub viewing_key: String,
    pub receiver_preimage: String,
}

/// An address a payment can be sent to. A symmetric key decodes as a
/// "receiving address" upstream, but it is a secret shared between two
/// wallets, not something to type into a recipient field: whoever holds it
/// can read and spend what is sent to it, and this app would keep it in
/// clear among the contacts. This app gives out no symmetric keys, and pays none.
pub fn parse_recipient(encoded: &str, network: Network) -> Result<ReceivingAddress> {
    let address = ReceivingAddress::from_bech32m(encoded.trim(), network)
        .with_context(|| format!("not a valid {network} address"))?;
    if matches!(address, ReceivingAddress::Symmetric(_)) {
        bail!("this is a symmetric key, which is a secret and not an address to pay to");
    }
    Ok(address)
}

/// Words in a phrase.
pub const PHRASE_WORDS: usize = 18;

/// Why the words cannot be a seed phrase, said for the person typing it, or
/// None when they can. Checked on the import screen before anything is
/// sealed or derived. A word off the list is named by position, since that
/// is a typo; real words that fail the checksum are a wrong or misplaced
/// word, and the backup is the only place to check.
pub fn phrase_problem(words: &[String]) -> Option<String> {
    if words.len() != PHRASE_WORDS {
        return Some(format!(
            "A seed phrase has {PHRASE_WORDS} words; this has {}.",
            words.len()
        ));
    }
    let list = bip39::Language::English.wordmap();
    for (i, word) in words.iter().enumerate() {
        let word = word.trim();
        if list.get_bits(word).is_err() {
            return Some(format!(
                "Word {}, \"{word}\", is not in the word list.",
                i + 1
            ));
        }
    }
    match SecretKeyMaterial::from_phrase(words.iter().map(|w| w.trim())) {
        Ok(_) => None,
        Err(_) => Some(
            "Every word is on the list, but together they are not a valid seed phrase. \
             Check the words and their order against the seed phrase you wrote down."
                .to_string(),
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use neptune_wallet::twenty_first::prelude::BFieldElement;
    use neptune_wallet::twenty_first::prelude::XFieldElement;

    fn fixed_phrase() -> Vec<String> {
        SecretKeyMaterial(XFieldElement::new([
            BFieldElement::new(1),
            BFieldElement::new(2),
            BFieldElement::new(3),
        ]))
        .to_phrase()
    }

    #[test]
    fn a_real_phrase_has_no_problem() {
        assert_eq!(phrase_problem(&fixed_phrase()), None);
        assert_eq!(phrase_problem(&Account::generate_phrase()), None);
    }

    #[test]
    fn a_typo_is_named_by_position() {
        let mut words = fixed_phrase();
        words[6] = "abandom".to_string();
        assert_eq!(
            phrase_problem(&words).unwrap(),
            "Word 7, \"abandom\", is not in the word list."
        );
    }

    #[test]
    fn a_symmetric_key_is_held_but_has_no_address() {
        let mut account = Account::from_phrase(&fixed_phrase(), Network::Main).unwrap();
        assert!(matches!(account.key(KeyKind::Symmetric, 0), SpendingKey::Symmetric(_)));
        assert!(account.address(KeyKind::Symmetric, 0).is_err());
        let hash = account.key(KeyKind::Symmetric, 2).lock_script_hash();
        assert_eq!(account.key_for_lock_script_hash(hash), Some((KeyKind::Symmetric, 2)));
    }

    #[test]
    fn a_viewing_key_leads_back_to_its_address() {
        use neptune_wallet::address::elliptic_curve_hybrid::EcHybridViewingKey;
        use neptune_wallet::address::generation_address::GenerationViewingKey;

        let network = Network::Main;
        let mut account = Account::from_phrase(&fixed_phrase(), network).unwrap();
        for kind in [KeyKind::Generation, KeyKind::EcHybrid, KeyKind::Viewing] {
            let address = account.address(kind, 1).unwrap();
            let access = account.watch_access(kind, 1).unwrap();
            let key = &access.viewing_key;
            let watched: ReceivingAddress = match kind {
                KeyKind::Generation => {
                    assert!(key.starts_with("nolgavk"), "{key}");
                    GenerationViewingKey::from_bech32m(key, network).unwrap().to_address().into()
                }
                KeyKind::EcHybrid => {
                    assert!(key.starts_with("nechvk"), "{key}");
                    EcHybridViewingKey::from_bech32m(key, network).unwrap().to_address().into()
                }
                _ => {
                    assert_eq!(key, &address);
                    account.parse_address(key).unwrap()
                }
            };
            assert_eq!(watched.to_bech32m(network).unwrap(), address);
            // What a watch-only wallet checks before it trusts a preimage.
            let preimage = Digest::try_from_hex(&access.receiver_preimage).unwrap();
            assert_eq!(preimage.hash(), watched.privacy_digest());
            assert_ne!(access, account.watch_access(kind, 2).unwrap());
        }
        assert!(account.watch_access(KeyKind::Symmetric, 0).is_err());
    }

    #[test]
    fn watch_access_is_named_as_the_app_reads_it() {
        let mut account = Account::from_phrase(&fixed_phrase(), Network::Main).unwrap();
        let json = serde_json::to_value(account.watch_access(KeyKind::Viewing, 0).unwrap()).unwrap();
        assert!(json["viewingKey"].as_str().unwrap().starts_with("nview"));
        assert_eq!(json["receiverPreimage"].as_str().unwrap().len(), 80);
    }

    #[test]
    fn a_short_phrase_is_counted() {
        let words = fixed_phrase()[..17].to_vec();
        assert_eq!(
            phrase_problem(&words).unwrap(),
            "A seed phrase has 18 words; this has 17."
        );
    }

    #[test]
    fn real_words_in_the_wrong_order_fail_the_checksum() {
        let mut words = fixed_phrase();
        words.swap(0, 17);
        let problem = phrase_problem(&words).unwrap();
        assert!(problem.starts_with("Every word is on the list"), "{problem}");
    }
}
