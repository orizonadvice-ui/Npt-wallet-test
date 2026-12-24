//! Checking the chain on this device. Since soft fork epsilon each block
//! carries a proof that the block before it is valid, and so on back to the
//! block the fork was built on. Verifying the newest block's proof therefore
//! checks every rule for every block since, without reading them.
//!
//! What is left to take from the node is which chain it follows: another
//! valid chain with less work. The proof also counts the work done since the
//! fork, so two nodes can be compared by it.

use anyhow::bail;
use anyhow::Result;
use neptune_consensus::block::validity::block_program::BlockProgram;
use neptune_consensus::block::validity::predecessor_is_valid::PredecessorIsValid;
use neptune_consensus::block::Block;
use neptune_consensus::block::BlockProof;
use neptune_consensus::consensus_rule_set::ConsensusRuleSet;
use neptune_primitives::difficulty_control::difficulty_control;
use neptune_primitives::mast_hash::MastHash;
use neptune_primitives::network::Network;
use neptune_rpc_api::model::block::RpcBlock;
use neptune_wallet::tasm_lib::triton_vm;
use neptune_wallet::tasm_lib::triton_vm::stark::Stark;
use neptune_wallet::twenty_first::util_types::mmr::mmr_trait::Mmr;
use serde::Deserialize;
use serde::Serialize;

/// Blocks may be dated this far ahead, as the network allows, and a phone's clock may be off.
const AHEAD_MS: u64 = 60 * 60 * 1000;

/// The block the fork was built on, height 62,499 of the main network, as its
/// chain had it on 24 December 2026, 6,270 blocks later. Written down here so
/// that no node can show a valid chain built on another past.
const MAIN_BUILT_ON: &str = "402f082ed5ea26cfa0818e167f83db12e4ffd2ace28ec6d3e6f5daf1712d74b0dcf1010000000000";

/// What the proof showed.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Checked {
    pub height: u64,
    pub hash: String,
    /// The block the proof speaks for, with all before it.
    pub previous: String,
    /// The first height the proof covers.
    pub from: u64,
    /// The block the covered chain is built on.
    pub built_on: String,
    pub timestamp_ms: u64,
    /// Work since the fork, as the proof counts it, as text: it can pass 2^53.
    pub work: String,
    /// The network's own test proofs, which show nothing.
    pub mock: bool,
}

pub fn check(network: Network, block: RpcBlock, now_ms: u64) -> Result<Checked> {
    let block: Block = block.into();
    let hash = block.hash();
    let header = block.header();
    let body = block.body();
    let height: u64 = header.height.into();
    let from: u64 = ConsensusRuleSet::epsilon_activation_block_height(network).into();
    if height < from {
        bail!("The chain has not reached the block from which each one proves those before it ({from}).");
    }
    let BlockProof::SingleProof(proof) = &block.proof else {
        bail!("The node gave its newest block without the proof.");
    };
    if body.block_mmr_accumulator.num_leafs() != height {
        bail!("The node's newest block does not hold together: its height is not the number of blocks before it.");
    }
    if header.timestamp.0.value() > now_ms.saturating_add(AHEAD_MS) {
        bail!("The node's newest block is dated in the future. If this device's date and time are right, try another node.");
    }

    let rules = ConsensusRuleSet::infer_from(network, header.height);
    let required = PredecessorIsValid::required_claim(body.mast_hash(), header.height, network);
    let Some(parent) = block.appendix().find(&required).and_then(|claim| PredecessorIsValid::parse_output(&claim.output)) else {
        bail!("The node's newest block does not say that the block before it is valid.");
    };
    if parent.hash != header.prev_block_digest {
        bail!("The node's newest block proves another chain than the one it is on.");
    }
    let added = if rules.use_parent_difficulty() { parent.difficulty } else { header.difficulty };
    if header.cumulative_proof_of_work != parent.cumulative_proof_of_work + added {
        bail!("The node's newest block claims an amount of work that does not add up.");
    }
    if network == Network::Main {
        if parent.activation_parent_hash.to_hex() != MAIN_BUILT_ON {
            bail!("The node's chain is not the main network's: it is built on another past. Do not trust this node: choose another one.");
        }
        let Some(parent_height) = header.height.previous() else {
            bail!("The node's newest block is the first of all.");
        };
        // The block names its own difficulty: it must be the one its parent's leads to.
        let expected = difficulty_control(header.timestamp, parent.timestamp, parent.difficulty, network.target_block_interval(), parent_height);
        if header.difficulty != expected || !block.has_proof_of_work_against(network, parent.timestamp, parent.difficulty) {
            bail!("The node's newest block does not carry the proof of work it needs.");
        }
    }

    let mock = network.use_mock_proof();
    let holds = if mock {
        proof.is_valid_mock()
    } else {
        let claim = BlockProgram::claim(body, block.appendix(), rules);
        triton_vm::verify(Stark::default(), &claim, &proof.clone().into())
    };
    if !holds {
        bail!("The proof of the node's newest block is wrong. Do not trust this node: choose another one.");
    }
    Ok(Checked {
        height,
        hash: hash.to_hex(),
        previous: parent.hash.to_hex(),
        from,
        built_on: parent.activation_parent_hash.to_hex(),
        timestamp_ms: header.timestamp.0.value(),
        work: parent.work_since_activation.to_string(),
        mock,
    })
}
