//! Guesser rewards: the block's header names the key that gets them, and no
//! announcement does. Held against real mainnet blocks 54,000 and 54,001
//! (the fixtures of `chain.rs`), with the first block's guesser replaced by
//! a key of the wallet under test. That changes the block's hash, so the
//! wallet is a regtest one, where proof of work is not checked.

use neptune_consensus::block::guesser_receiver_data::GuesserReceiverData;
use neptune_consensus::transaction::transaction_kernel::TransactionKernelProxy;
use neptune_consensus::type_scripts::native_currency_amount::NativeCurrencyAmount;
use neptune_mutator_set::commit;
use neptune_mutator_set::removal_record::chunk_dictionary::ChunkDictionary;
use neptune_mutator_set::removal_record::RemovalRecord;
use neptune_primitives::network::Network;
use neptune_primitives::timestamp::Timestamp;
use neptune_rpc_api::model::message::GetBlocksResponse;
use neptune_rpc_api::model::wallet::block::RpcWalletBlock;
use neptune_wallet::tasm_lib::prelude::Digest;
use neptune_wallet::tasm_lib::prelude::Tip5;
use num_traits::Zero;
use serde::Deserialize;
use vault_core::account::Account;
use vault_core::account::KeyKind;
use vault_core::account::SCAN_LOOKAHEAD;
use vault_core::chain;
use vault_core::chain::Expectation;
use vault_core::scan;
use vault_core::scan::NextKeyIndices;
use vault_core::scan::ScanResult;

const HEIGHT: u64 = 54_000;

/// A new wallet's indices: it starts with generation address 0.
const NEW_WALLET: NextKeyIndices = NextKeyIndices { generation: 1, ec_hybrid: 0, viewing: 0, symmetric: 0 };

fn account() -> Account {
    Account::from_phrase(&Account::generate_phrase(), Network::RegTest).unwrap()
}

fn real_blocks() -> Vec<RpcWalletBlock> {
    #[derive(Deserialize)]
    struct Envelope {
        result: GetBlocksResponse,
    }
    let text = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/blocks-54000-54001.json")).unwrap();
    serde_json::from_str::<Envelope>(&text).unwrap().result.blocks
}

/// Block 54,000 with `guesser` in its header.
fn block_guessed_by(guesser: GuesserReceiverData) -> RpcWalletBlock {
    let mut block = real_blocks().remove(0);
    block.kernel.header.guesser_receiver_data = guesser.into();
    block
}

fn scan_one(account: &mut Account, block: RpcWalletBlock, next_key_indices: NextKeyIndices) -> ScanResult {
    let expectation = Expectation { from: HEIGHT, to: HEIGHT, prev_hash: None, watch: vec![] };
    scan::scan_blocks(account, vec![block], vec![], next_key_indices, SCAN_LOOKAHEAD, &expectation).unwrap()
}

fn nau(amount: &str) -> i128 {
    amount.parse().unwrap()
}

/// The coin indices below rest on this: the chain's list of coins takes a
/// block's outputs first, then the two coins of its guesser.
#[test]
fn real_blocks_count_the_reward_after_their_outputs() {
    let blocks = chain::hashed(real_blocks());
    let (hash, first) = &blocks[0];
    let (_, second) = &blocks[1];
    let records = first.all_addition_records(*hash).unwrap();
    assert_eq!(records.len(), first.body.transaction_kernel.outputs.len() + 2);
    assert_eq!(second.body.num_aocl_leafs_prior(), first.body.num_aocl_leafs_prior() + records.len() as u64);
}

#[test]
fn a_block_guessed_to_any_key_of_the_wallet_credits_its_reward() {
    let mut account = account();
    for (kind, index) in [(KeyKind::Generation, 0), (KeyKind::Generation, 4), (KeyKind::EcHybrid, 2), (KeyKind::Viewing, 5)] {
        let key = account.key(kind, index).clone();
        let block = block_guessed_by(key.guesser_receiver_data());
        let (hash, kernel) = chain::hashed(vec![block.clone()]).remove(0);
        let records = kernel.all_addition_records(hash).unwrap();
        let outputs = kernel.body.transaction_kernel.outputs.len();
        let prior = kernel.body.num_aocl_leafs_prior();
        let fee = kernel.body.transaction_kernel.fee.to_nau();
        assert!(fee > 0);

        let result = scan_one(&mut account, block, NEW_WALLET);
        let coins = &result.blocks[0].incoming;
        assert_eq!(coins.len(), 2, "{kind:?} {index}: the reward's two coins, and nothing else in this block");

        // Half is time-locked for three years; together they are the block's fee.
        assert_eq!(coins.iter().map(|c| nau(&c.amount_nau)).sum::<i128>(), fee);
        let locked: Vec<_> = coins.iter().filter(|c| c.release_date_ms.is_some()).collect();
        assert_eq!(locked.len(), 1);
        assert_eq!(nau(&locked[0].amount_nau), fee / 2);
        assert_eq!(locked[0].release_date_ms, Some((kernel.header.timestamp + Timestamp::years(3)).0.value()));

        for (i, coin) in coins.iter().enumerate() {
            assert_eq!((coin.key_kind, coin.key_index), (kind, index));
            assert_eq!(coin.recovery.utxo.lock_script_hash(), key.lock_script_hash());
            assert_eq!(coin.confirmed_height, HEIGHT);
            assert_eq!(coin.confirmed_block, hash.to_hex());
            assert_eq!(coin.own_build_height, None);

            // What is kept opens the block's record at the coin's place in
            // the chain's list: what a spend has to show.
            let position = outputs + i;
            assert_eq!(coin.recovery.aocl_index, prior + position as u64);
            let opened = commit(Tip5::hash(&coin.recovery.utxo), coin.recovery.sender_randomness, coin.recovery.receiver_preimage.hash());
            assert_eq!(opened, records[position]);
            assert_eq!(coin.commitment, records[position].canonical_commitment.to_hex());
            assert_eq!(coin.hash, scan::coin_key(Tip5::hash(&coin.recovery.utxo), coin.recovery.aocl_index));
        }

        let mut used = NEW_WALLET;
        used.mark_used(kind, index);
        assert_eq!(result.next_key_indices, used, "{kind:?} {index}: the key counts as used");
    }
}

#[test]
fn a_block_guessed_by_someone_else_credits_nothing() {
    let mut account = account();
    let result = scan_one(&mut account, real_blocks().remove(0), NEW_WALLET);
    assert!(result.blocks[0].incoming.is_empty());
    assert_eq!(result.next_key_indices, NEW_WALLET);
}

#[test]
fn a_guesser_key_is_found_up_to_the_lookahead_and_no_further() {
    let mut account = account();
    let beyond = NEW_WALLET.generation + SCAN_LOOKAHEAD + 1;
    let guesser = account.key(KeyKind::Generation, beyond).guesser_receiver_data();

    let result = scan_one(&mut account, block_guessed_by(guesser), NEW_WALLET);
    assert!(result.blocks[0].incoming.is_empty());
    assert_eq!(result.next_key_indices, NEW_WALLET);

    // One more address in use brings the key within reach.
    let further = NextKeyIndices { generation: NEW_WALLET.generation + 1, ..NEW_WALLET };
    let result = scan_one(&mut account, block_guessed_by(guesser), further);
    assert_eq!(result.blocks[0].incoming.len(), 2);
    assert_eq!(result.next_key_indices.generation, beyond + 1);
}

/// Only the key's own receiver digest opens the coins: with another one
/// beside this wallet's lock script, nothing here could spend them.
#[test]
fn a_reward_under_another_receiver_digest_is_not_credited() {
    let mut account = account();
    let own = account.key(KeyKind::Generation, 0).guesser_receiver_data();
    let guesser = GuesserReceiverData { receiver_digest: Digest::default(), ..own };
    let result = scan_one(&mut account, block_guessed_by(guesser), NEW_WALLET);
    assert!(result.blocks[0].incoming.is_empty());
    assert_eq!(result.next_key_indices, NEW_WALLET);
}

#[test]
fn a_block_that_leaves_its_guesser_nothing_adds_no_coins() {
    let mut account = account();
    let guesser = account.key(KeyKind::Generation, 3).guesser_receiver_data();
    let mut block = block_guessed_by(guesser);
    block.kernel.body.transaction_kernel.fee = NativeCurrencyAmount::zero().into();
    let result = scan_one(&mut account, block, NEW_WALLET);
    assert!(result.blocks[0].incoming.is_empty());
    assert_eq!(result.next_key_indices.generation, 4, "the key was still used");
}

#[test]
fn a_spent_reward_coin_is_seen_as_spent() {
    let mut account = account();
    let guesser = account.key(KeyKind::Generation, 0).guesser_receiver_data();
    let result = scan_one(&mut account, block_guessed_by(guesser), NEW_WALLET);
    let coins = result.blocks[0].incoming.clone();
    let spendable = coins.iter().find(|c| c.release_date_ms.is_none()).unwrap();

    let spend = TransactionKernelProxy {
        inputs: vec![RemovalRecord {
            absolute_indices: spendable.absolute_index_set(),
            target_chunks: ChunkDictionary::default(),
        }],
        outputs: vec![],
        announcements: vec![],
        fee: NativeCurrencyAmount::zero(),
        coinbase: None,
        timestamp: Timestamp::now(),
        mutator_set_hash: Digest::default(),
        merge_bit: false,
    }
    .into_kernel();
    let (incoming, spent, _) =
        scan::scan_kernel(&mut account, &spend, &[], 0, &coins, result.next_key_indices, SCAN_LOOKAHEAD, HEIGHT + 1, "01", 0);
    assert!(incoming.is_empty());
    assert_eq!(spent, vec![spendable.hash.clone()]);
}
