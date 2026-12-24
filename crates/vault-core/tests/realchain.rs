//! The proof of the main network's newest block, as a node gave it. Skipped
//! unless TIP_JSON names a file holding a node's answer to `chain_tip`.

use neptune_primitives::network::Network;
use neptune_rpc_api::model::block::RpcBlock;
use vault_core::chainproof::check;

#[derive(serde::Deserialize)]
struct Tip {
    block: RpcBlock,
}

#[derive(serde::Deserialize)]
struct Answer {
    result: Tip,
}

#[test]
fn the_real_chain_proves_itself() {
    let Ok(path) = std::env::var("TIP_JSON") else { return };
    let text = std::fs::read_to_string(path).unwrap();
    let block = || serde_json::from_str::<Answer>(&text).unwrap().result.block;
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as u64;
    let started = std::time::Instant::now();
    let checked = check(Network::Main, block(), now).unwrap();
    println!("verified in {:?}: {checked:?}", started.elapsed());
    assert!(!checked.mock);

    // One number of the proof changed, and one of what it is about.
    let mut other = serde_json::to_value(block().proof).unwrap().as_str().unwrap().to_string();
    let n = other.len() / 2;
    let digit = if other[n..].starts_with('1') { "2" } else { "1" };
    other.replace_range(n..n + 1, digit);
    let mut wrong = block();
    wrong.proof = serde_json::from_value(serde_json::Value::String(other)).unwrap();
    assert!(check(Network::Main, wrong, now).is_err());
    let mut wrong = block();
    let mut header = serde_json::to_value(&wrong.kernel.header).unwrap();
    header["cumulativeProofOfWork"] = serde_json::json!("1");
    wrong.kernel.header = serde_json::from_value(header).unwrap();
    assert!(check(Network::Main, wrong, now).is_err());
}
