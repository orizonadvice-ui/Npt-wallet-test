//! A seed phrase cut into parts, so that some of them, and no fewer, give it
//! back: the scheme of `neptune-cli shamir-share`, through the same code of
//! neptune-wallet, so parts made here also work there and the other way
//! round. Each part is itself 18 words and a number.
//!
//! A part made here also carries two short values the command line's lacks:
//! the split it is from, since parts of two splits combine into words that
//! open an empty wallet, and a check of the phrase they give back.

use anyhow::bail;
use anyhow::Context;
use anyhow::Result;
use itertools::Itertools;
use neptune_wallet::secret_key_material::SecretKeyMaterial;
use rand::RngExt;
use serde::Deserialize;
use serde::Serialize;
use sha2::Digest;
use sha2::Sha256;

/// The most parts a phrase is cut into here.
pub const MAX_PARTS: usize = 8;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Part {
    /// Its number, from 1.
    pub index: usize,
    /// How many were made; for the person only.
    pub of: usize,
    /// How many give the phrase back.
    pub need: usize,
    /// Which split it is from. Absent on a part typed in by its words.
    #[serde(default)]
    pub set: Option<String>,
    /// Tells whether the right phrase came back. The phrase has 192 random
    /// bits, so these 32 bits of a hash of it help nobody guess it.
    #[serde(default)]
    pub check: Option<String>,
    pub words: Vec<String>,
}

fn check_of(set: &str, words: &[String]) -> String {
    let mut hash = Sha256::new();
    hash.update(b"abyss recovery part v1|");
    hash.update(set.as_bytes());
    hash.update(b"|");
    hash.update(words.join(" ").as_bytes());
    hex::encode(&hash.finalize()[..4])
}

fn combine(need: usize, parts: &[&Part]) -> Result<Vec<String>> {
    let shares = parts
        .iter()
        .map(|p| {
            let secret = SecretKeyMaterial::from_phrase(p.words.iter().map(|w| w.trim()))
                .with_context(|| format!("The words of part {} are not right. Check them against the part itself.", p.index))?;
            Ok((p.index, secret))
        })
        .collect::<Result<Vec<_>>>()?;
    match SecretKeyMaterial::combine_shamir(need, shares) {
        Ok(secret) => Ok(secret.to_phrase()),
        Err(_) => bail!("These parts do not fit together. They may be from different wallets, or one may have the wrong number."),
    }
}

/// Cut a phrase into `of` parts, any `need` of which give it back. Every way
/// of choosing `need` of them is tried before any is handed out.
pub fn split(words: &[String], need: usize, of: usize) -> Result<Vec<Part>> {
    if need < 2 || need > of || of > MAX_PARTS {
        bail!("cannot make {of} parts of which {need} are needed");
    }
    let secret = SecretKeyMaterial::from_phrase(words.iter().map(|w| w.trim())).context("invalid seed phrase")?;
    let phrase = secret.to_phrase();
    let mut rng = rand::rng();
    let set = hex::encode(rng.random::<[u8; 4]>());
    let check = check_of(&set, &phrase);
    let parts: Vec<Part> = secret
        .share_shamir(need, of, rng.random())
        .map_err(|e| anyhow::anyhow!("the phrase could not be cut into parts: {e:?}"))?
        .into_iter()
        .map(|(index, share)| Part { index, of, need, set: Some(set.clone()), check: Some(check.clone()), words: share.to_phrase() })
        .collect();
    for some in parts.iter().combinations(need) {
        if combine(need, &some)? != phrase {
            bail!("the parts did not give the phrase back, so none was made; try again");
        }
    }
    Ok(parts)
}

/// The phrase that `parts` give back. Fewer than needed, parts of two
/// splits, and one part twice are refused with a sentence for the person.
pub fn join(parts: &[Part]) -> Result<Vec<String>> {
    let Some(first) = parts.first() else { bail!("No part yet.") };
    let need = first.need;
    if need < 2 || parts.iter().any(|p| p.need != need) {
        bail!("These parts do not fit together: they need different numbers of parts.");
    }
    if parts.iter().any(|p| p.index == 0) {
        bail!("Parts are numbered from 1.");
    }
    if !parts.iter().map(|p| p.index).all_unique() {
        bail!("The same part is there twice. Each must have its own number.");
    }
    if parts.iter().filter_map(|p| p.set.as_ref()).unique().count() > 1 {
        bail!("These parts were made at different times, so they do not fit together.");
    }
    if parts.len() < need {
        bail!("{} of {need} parts so far.", parts.len());
    }
    let phrase = combine(need, &parts.iter().collect_vec())?;
    for part in parts {
        if let (Some(set), Some(check)) = (&part.set, &part.check) {
            if *check != check_of(set, &phrase) {
                bail!("These parts do not give a wallet back. Check the number and the words of each.");
            }
        }
    }
    Ok(phrase)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::account::Account;

    fn bare(index: usize, words: &str) -> Part {
        Part { index, of: 3, need: 2, set: None, check: None, words: words.split(' ').map(String::from).collect() }
    }

    #[test]
    fn any_two_of_three_give_the_phrase_back_and_one_does_not() {
        let phrase = Account::generate_phrase();
        let parts = split(&phrase, 2, 3).unwrap();
        assert_eq!(parts.iter().map(|p| p.index).collect_vec(), [1, 2, 3]);
        for some in parts.iter().cloned().combinations(2) {
            assert_eq!(join(&some).unwrap(), phrase);
            assert_eq!(join(&some.into_iter().rev().collect_vec()).unwrap(), phrase);
        }
        assert_eq!(join(&parts).unwrap(), phrase);
        for part in &parts {
            assert_ne!(part.words, phrase);
            assert!(join(std::slice::from_ref(part)).unwrap_err().to_string().contains("1 of 2"));
        }
    }

    #[test]
    fn three_of_five_needs_three() {
        let phrase = Account::generate_phrase();
        let parts = split(&phrase, 3, 5).unwrap();
        for some in parts.iter().cloned().combinations(3) {
            assert_eq!(join(&some).unwrap(), phrase);
        }
        assert!(join(&parts[..2]).is_err());
        // Two of them, passed off as enough, are found out.
        let lied = parts[..2].iter().cloned().map(|p| Part { need: 2, ..p }).collect_vec();
        assert!(join(&lied).is_err());
    }

    #[test]
    fn mixed_and_repeated_parts_are_refused() {
        let phrase = Account::generate_phrase();
        let one = split(&phrase, 2, 3).unwrap();
        let other = split(&phrase, 2, 3).unwrap();
        assert!(join(&[one[0].clone(), other[1].clone()]).unwrap_err().to_string().contains("different times"));
        assert!(join(&[one[0].clone(), one[0].clone()]).unwrap_err().to_string().contains("twice"));
        // A wrong number is caught by the check.
        assert!(join(&[one[0].clone(), Part { index: 3, ..one[1].clone() }]).is_err());
        assert!(split(&phrase, 1, 3).is_err());
        assert!(split(&phrase, 4, 3).is_err());
        assert!(split(&phrase, 2, MAX_PARTS + 1).is_err());
    }

    /// The three shares printed in neptune-core's user guide
    /// (docs/src/user-guides/shamir-secret-sharing.md): any two agree.
    #[test]
    fn parts_made_by_neptune_cli_work_here() {
        let shares = [
            bare(1, "because curtain remove marble divide what early tilt debate evidence tag ramp acquire side tenant cloud nature index"),
            bare(2, "twenty pretty shiver position panda frown cargo target country deliver remind label kick call exchange vital absent barely"),
            bare(3, "senior comfort stomach since yard dove ability okay cloth chaos attack enough tilt junk risk sail horse primary"),
        ];
        let found = shares.iter().cloned().combinations(2).map(|some| join(&some).unwrap()).collect_vec();
        assert_eq!(found[0], found[1]);
        assert_eq!(found[0], found[2]);
        assert_eq!(join(&shares).unwrap(), found[0]);
    }

    /// The other way round: neptune-wallet's own function, which the command line calls, reads ours.
    #[test]
    fn parts_made_here_work_in_neptune_cli() {
        let phrase = Account::generate_phrase();
        let shares = split(&phrase, 2, 3).unwrap().into_iter().skip(1).map(|p| (p.index, SecretKeyMaterial::from_phrase(p.words.iter()).unwrap())).collect_vec();
        assert_eq!(SecretKeyMaterial::combine_shamir(2, shares).unwrap().to_phrase(), phrase);
    }
}
