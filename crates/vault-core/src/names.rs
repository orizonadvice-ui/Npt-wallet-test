//! `.npt` names: a short name for an address, written on the chain itself.
//!
//! A claim is an announcement in an ordinary transaction: a mark, a number
//! drawn from the name, then the name and the address. The first claim of a
//! name in the chain's order is the one that counts, for good; later ones
//! are passed over. A node's announcement index finds the claims of a name,
//! so no server of ours is needed, but nothing in the network's rules knows
//! about names: this is a convention, which other wallets may take up.
//!
//! The node that answers could keep the first claim to itself and show a
//! later one. It could also make up a block, for a small part of the work the network
//! puts into one (chain.rs, MAIN_FLOOR): the block is read by itself, not on
//! the chain. An omission cannot be seen from here, so the app says which address it
//! found and lets the person check it once.

use anyhow::bail;
use anyhow::Result;
use neptune_consensus::transaction::announcement::Announcement;
use neptune_primitives::announcement_flag::AnnouncementFlag;
use neptune_primitives::network::Network;
use neptune_rpc_api::model::wallet::block::RpcWalletBlock;
use neptune_wallet::tasm_lib::prelude::Tip5;
use neptune_wallet::tasm_lib::triton_vm::prelude::BFieldElement;
use serde::Deserialize;
use serde::Serialize;

use crate::account::parse_recipient;
use crate::chain;

/// "npt-name" in ASCII, as a number: the mark of a claim.
pub const NAME_FLAG: u64 = 0x6e70_742d_6e61_6d65;
const VERSION: u64 = 1;
/// Bytes to a field element: seven always fit.
const PACK: usize = 7;
const MAX_ADDRESS: usize = 5000;

/// The name as it is written on the chain: lower case, without `.npt`.
pub fn clean(name: &str) -> Result<String> {
    let name = name.trim().to_ascii_lowercase();
    let name = name.strip_suffix(".npt").unwrap_or(&name).to_string();
    let plain = name.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-');
    if !(3..=32).contains(&name.len()) || !plain || name.starts_with('-') || name.ends_with('-') {
        bail!("A name has 3 to 32 letters from a to z, digits or hyphens, and does not begin or end with a hyphen.");
    }
    Ok(name)
}

fn pack(text: &str) -> Vec<BFieldElement> {
    text.as_bytes()
        .chunks(PACK)
        .map(|chunk| BFieldElement::new(chunk.iter().fold(0u64, |sum, b| (sum << 8) | u64::from(*b))))
        .collect()
}

fn unpack(elements: &[BFieldElement], len: usize) -> Option<String> {
    if elements.len() != len.div_ceil(PACK) {
        return None;
    }
    let mut bytes = Vec::with_capacity(len);
    for (i, element) in elements.iter().enumerate() {
        let here = PACK.min(len - i * PACK);
        let value = element.value();
        if value >> (8 * here) != 0 {
            return None;
        }
        bytes.extend((0..here).rev().map(|n| (value >> (8 * n)) as u8));
    }
    String::from_utf8(bytes).ok()
}

/// What a node's index is asked for to find the claims of `name`.
pub fn flag(name: &str) -> Result<AnnouncementFlag> {
    let name = clean(name)?;
    let id = Tip5::hash_varlen(&name.bytes().map(|b| BFieldElement::new(b.into())).collect::<Vec<_>>());
    Ok(AnnouncementFlag { flag: BFieldElement::new(NAME_FLAG), receiver_id: id.values()[0] })
}

pub fn claim(name: &str, address: &str, network: Network) -> Result<Announcement> {
    let name = clean(name)?;
    let address = address.trim();
    parse_recipient(address, network)?;
    if address.len() > MAX_ADDRESS {
        bail!("this address is too long to be given a name");
    }
    let AnnouncementFlag { flag, receiver_id } = flag(&name)?;
    let mut message = vec![flag, receiver_id, BFieldElement::new(VERSION), BFieldElement::new(name.len() as u64), BFieldElement::new(address.len() as u64)];
    message.extend(pack(&name));
    message.extend(pack(address));
    Ok(Announcement::new(message))
}

/// The name and address of a claim, or None when it is not a whole one for this network.
pub fn read(announcement: &Announcement, network: Network) -> Option<(String, String)> {
    let [mark, id, version, name_len, address_len, rest @ ..] = &announcement.message[..] else {
        return None;
    };
    if mark.value() != NAME_FLAG || version.value() != VERSION {
        return None;
    }
    let name_len = usize::try_from(name_len.value()).ok().filter(|n| (3..=32).contains(n))?;
    let address_len = usize::try_from(address_len.value()).ok().filter(|n| (1..=MAX_ADDRESS).contains(n))?;
    let split = name_len.div_ceil(PACK);
    if rest.len() < split {
        return None;
    }
    let name = unpack(&rest[..split], name_len)?;
    let address = unpack(&rest[split..], address_len)?;
    let whole = clean(&name).is_ok_and(|clean| clean == name)
        && flag(&name).is_ok_and(|flag| flag.receiver_id == *id)
        && parse_recipient(&address, network).is_ok();
    whole.then_some((name, address))
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Claim {
    pub name: String,
    pub address: String,
    pub height: u64,
}

/// The first claim of `name` in a node's answer, or None. The blocks are held to what was asked for.
pub fn find(blocks: Vec<RpcWalletBlock>, name: &str, network: Network, expectation: &chain::Expectation) -> Result<Option<Claim>> {
    let wanted = clean(name)?;
    let blocks = chain::hashed(blocks);
    chain::check(network, &blocks, expectation)?;
    for (_, kernel) in &blocks {
        for announcement in &kernel.body.transaction_kernel.announcements {
            if let Some((name, address)) = read(announcement, network).filter(|(name, _)| *name == wanted) {
                return Ok(Some(Claim { name, address, height: kernel.header.height.into() }));
            }
        }
    }
    Ok(None)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::account::Account;
    use crate::account::KeyKind;

    fn address(kind: KeyKind) -> String {
        Account::from_phrase(&Account::generate_phrase(), Network::Main).unwrap().address(kind, 0).unwrap()
    }

    #[test]
    fn a_claim_reads_back_for_every_kind_of_address() {
        for kind in [KeyKind::Generation, KeyKind::EcHybrid, KeyKind::Viewing] {
            let address = address(kind);
            for name in ["bob", "abyssal", "abyssale", "a-name-of-thirty-two-letters-abc"] {
                let made = claim(name, &address, Network::Main).unwrap();
                assert_eq!(read(&made, Network::Main), Some((name.to_string(), address.clone())));
                assert_eq!(read(&made, Network::RegTest), None);
                let flag = flag(name).unwrap();
                assert_eq!((made.message[0], made.message[1]), (flag.flag, flag.receiver_id));
            }
            println!("{kind:?}: {} characters, {} numbers", address.len(), claim("bob", &address, Network::Main).unwrap().message.len());
        }
    }

    #[test]
    fn no_names_for_real_money_yet() {
        let on = |network: Network| {
            let address = Account::from_phrase(&Account::generate_phrase(), network).unwrap().address(KeyKind::Viewing, 0).unwrap();
            assert!(crate::send::is_payable(&address, network));
            crate::send::is_payable(&format!("{}bob:{address}", crate::send::NAME_PREFIX), network)
        };
        assert!(on(Network::RegTest));
        assert!(!on(Network::Main));
    }

    #[test]
    fn names_are_plain_and_one_name_has_one_spelling() {
        assert_eq!(clean(" Alice.NPT ").unwrap(), "alice");
        for bad in ["", "ab", "-abc", "abc-", "al ice", "alicé", "аlice", "a.b.c", &"a".repeat(33)] {
            assert!(clean(bad).is_err(), "{bad}");
        }
    }

    /// A damaged or dressed-up claim is no claim: it must not take a name.
    #[test]
    fn half_claims_are_passed_over() {
        let made = claim("alice", &address(KeyKind::Viewing), Network::Main).unwrap();
        let mut other_name = made.clone();
        other_name.message[1] = flag("bobby").unwrap().receiver_id;
        let mut cut = made.clone();
        cut.message.pop();
        let mut longer = made.clone();
        longer.message.push(BFieldElement::new(1));
        let mut version = made.clone();
        version.message[2] = BFieldElement::new(2);
        let mut letter = made.clone();
        letter.message[8] += BFieldElement::new(1);
        let mut huge = made.clone();
        huge.message[4] = BFieldElement::new(u64::MAX >> 1);
        for bad in [other_name, cut, longer, version, letter, huge, Announcement::new(vec![]), Announcement::new(made.message[..3].to_vec())] {
            assert_eq!(read(&bad, Network::Main), None);
        }
    }
}
