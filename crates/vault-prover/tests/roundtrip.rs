//! Native end-to-end check: prove a ProofCollection with vault-prover and
//! verify it with the consensus crate's own verifier, as a node would.
//!
//! Proving takes minutes, so the test is ignored by default:
//!
//!   cargo test --release -p vault-prover -- --ignored

use neptune_consensus::consensus_rule_set::ConsensusRuleSet;
use neptune_consensus::transaction::primitive_witness::PrimitiveWitness;
use neptune_consensus::transaction::transaction_proof::TransactionProof;
use neptune_primitives::mast_hash::MastHash;
use neptune_primitives::network::Network;
use proptest::strategy::Strategy;
use proptest::strategy::ValueTree;
use proptest::test_runner::TestRunner;
use vault_prover::prove_proof_collection;
use vault_prover::LdeTrace;
use vault_prover::ProgressEvent;

#[tokio::test]
#[ignore = "proves a full ProofCollection, takes minutes"]
async fn one_input_proof_collection_verifies_under_delta_and_epsilon() {
    let mut runner = TestRunner::deterministic();
    let witness = PrimitiveWitness::arbitrary_with_size_numbers(Some(1), 2, 0)
        .new_tree(&mut runner)
        .unwrap()
        .current();
    let rule_set = ConsensusRuleSet::HardforkDelta;
    // VAULT_PROFILE=1 prints Triton VM phase profiles (needs the profiler compiled in).
    let profile = std::env::var("VAULT_PROFILE").is_ok();
    // VAULT_LDE_CACHE=1 keeps the low-degree-extended trace in memory, as the
    // desktop app does; by default the test proves as the browser and Android do.
    let lde_trace = if std::env::var("VAULT_LDE_CACHE").is_ok() {
        LdeTrace::Cache
    } else {
        LdeTrace::NoCache
    };

    let mut events = vec![];
    let collection = prove_proof_collection(&witness, rule_set, lde_trace, profile, &mut |e| {
        if let ProgressEvent::Finished { name, millis, check_millis, profile, .. } = &e {
            eprintln!("{name}: {:.1} s, check {:.2} s", millis / 1000.0, check_millis / 1000.0);
            if let Some(report) = profile {
                eprintln!("{report}");
            }
        }
        events.push(e);
    })
    .expect("proving succeeds");

    assert_eq!(events.len(), 2 * vault_prover::num_sub_proofs(&witness));

    let kernel_mast_hash = witness.kernel.mast_hash();
    let proof = TransactionProof::ProofCollection(collection);
    for rule_set in [rule_set, ConsensusRuleSet::SoftforkEpsilon] {
        assert!(
            proof.verify(kernel_mast_hash, Network::Main, rule_set).await,
            "the node's verifier must accept the browser prover's output under {rule_set:?}"
        );
    }
}

#[test]
fn delta_and_epsilon_claims_carry_version_8() {
    assert_eq!(vault_prover::claim_version(ConsensusRuleSet::HardforkDelta), 8);
    assert_eq!(vault_prover::claim_version(ConsensusRuleSet::SoftforkEpsilon), 8);
    assert_eq!(vault_prover::claim_version(ConsensusRuleSet::HardforkGamma), 5);
}
