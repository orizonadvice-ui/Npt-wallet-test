import 'fake-indexeddb/auto';

import { afterEach, describe, expect, it } from 'vitest';

import { NodeError, type NodeClient, type RpcBlockHeader, type RpcWalletBlock } from '../node/rpc';
import { openVaultDb, type AccountRecord, type VaultDb } from '../storage/db';
import { CHAIN_PARTS, NOT_LINKED, type LedgerOp, type ScanExpectation, type ScanResult, type StoredUtxo, type WalletCore } from '../backend/types';
import { chainView, coin, testEngine, type TestEngine } from '../backend/engineForTests';
import { forgetBatchSize, STORAGE_FULL, SyncEngine } from './sync';

// A chain the fake node serves and a fake scan that "finds" what we tell it.
// Everything the wallet then does with what was found is the real engine's,
// compiled to wasm: these tests read back what it wrote.

function utxo(hash: string, height: number, amount: string, own: number | null = null): StoredUtxo {
  return coin(hash, height, { own_build_height: own, amount_nau: `${amount}000000000000000000000000000000`, amount });
}

class FakeNode {
  tip = 0;
  canonical = new Set<string>();
  getBlocksCalls: Array<[number, number]> = [];
  /** The coin index: heights flagged for this wallet, and spend heights per coin hash. */
  flagHeights: number[] = [];
  /** Answers to successive flag questions, for a wallet whose later keys only come into view round by round. */
  flagRounds: number[][] = [];
  canonicalQuestions = 0;
  spendHeights = new Map<string, number[]>();
  noIndex = false;
  networkName: string | null = 'regtest';
  /** Answer "canonical" this many times whatever is asked: a reorganisation that lands just after the check. */
  staleCanonicalAnswers = 0;
  /** Block times by height, where a test sets them; otherwise a second per block. */
  times = new Map<number, number>();
  async network() {
    return this.networkName;
  }
  async tipDigest() {
    return this.hashAt(this.tip);
  }
  async blockHeightsByFlags(_flagsJson: string): Promise<number[]> {
    if (this.noIndex) throw new Error("utxoindex_blockHeightsByFlags: Method not found");
    if (this.flagRounds.length > 0) this.flagHeights = this.flagRounds.shift() as number[];
    return [...this.flagHeights];
  }
  async blockHeightsBySpends(indexSetsJson: string): Promise<number[]> {
    const hashes = JSON.parse(indexSetsJson) as string[];
    return hashes.flatMap((h) => this.spendHeights.get(h) ?? []);
  }
  extendTo(height: number) {
    for (let h = this.tip + 1; h <= height; h++) this.canonical.add(`hash-${h}`);
    this.tip = height;
  }
  /** Replace blocks above `height` with a fork whose hashes differ. */
  forkAbove(height: number, newTip: number) {
    for (let h = height + 1; h <= this.tip; h++) this.canonical.delete(`hash-${h}`);
    for (let h = height + 1; h <= newTip; h++) this.canonical.add(`fork-${h}`);
    this.tip = newTip;
  }
  hashAt(h: number) {
    return this.canonical.has(`hash-${h}`) ? `hash-${h}` : `fork-${h}`;
  }
  async tipHeader(): Promise<RpcBlockHeader> {
    return { height: this.tip, prevBlockDigest: this.hashAt(this.tip - 1), timestamp: this.tip * 1000, difficulty: '1' };
  }
  async isBlockCanonical(digest: string) {
    this.canonicalQuestions += 1;
    if (this.staleCanonicalAnswers > 0) {
      this.staleCanonicalAnswers -= 1;
      return true;
    }
    return this.canonical.has(digest);
  }
  async getBlocksRaw(from: number, to: number, _unwanted?: AbortSignal): Promise<string> {
    this.getBlocksCalls.push([from, to]);
    return JSON.stringify({ jsonrpc: '2.0', id: 1, result: { blocks: await this.getBlocks(from, to) } });
  }

  async getBlocks(from: number, to: number): Promise<RpcWalletBlock[]> {
    const blocks: RpcWalletBlock[] = [];
    for (let h = from; h <= Math.min(to, this.tip); h++) {
      blocks.push({ kernel: { header: { height: h, prevBlockDigest: this.hashAt(h - 1), timestamp: this.times.get(h) ?? h * 1000, difficulty: '1' }, body: {}, appendix: [] }, proofLeaf: this.hashAt(h) });
    }
    return blocks;
  }
}

/** Stands in for the core's scan, which needs real blocks and keys. */
class FakeCore {
  /** height -> incoming utxos, and height -> spent hashes, scripted by tests. */
  incoming = new Map<number, StoredUtxo[]>();
  spent = new Map<number, string[]>();
  /** height -> output commitments the block carries. */
  outputs = new Map<number, string[]>();
  expectations: ScanExpectation[] = [];
  nextKeyIndexAfter = 1;
  /** Whether a competing chain the node shows holds more work than the wallet's: the core weighs it from real headers. */
  heavier = false;
  branchChecks: Array<[number, number]> = [];
  async checkBranch(op: Extract<LedgerOp, { op: 'checkBranch' }>) {
    this.branchChecks.push([op.from, op.to]);
    const last = (JSON.parse(op.blocksResponse) as { result: { blocks: RpcWalletBlock[] } }).result.blocks.at(-1);
    if (!last) return { last: null, heavier: false };
    return { last: { height: last.kernel.header.height, hash: last.proofLeaf, difficulty: [], cumulativePow: [] }, heavier: this.heavier };
  }
  /** The coin index is keyed by absolute index sets; the fake node keys it by coin hash. */
  async absoluteIndexSets() {
    return JSON.stringify(await vault.store.ledger('acc', { op: 'unspentHashes' }));
  }
  async scanBlocks(op: Extract<LedgerOp, { op: 'scanBlocks' }>): Promise<ScanResult> {
    const blocks = (JSON.parse(op.blocksResponse) as { result: { blocks: unknown[] } }).result.blocks;
    // What the engine hands the real scan to watch for: the pending sends' outputs.
    const expectation: ScanExpectation = { from: op.from, to: op.to, prev_hash: op.prevHash, watch: await vault.store.ledger('acc', { op: 'watchedCommitments' }) };
    this.expectations.push(expectation);
    // The real core's checks, as far as the engine depends on them.
    const first = (blocks as RpcWalletBlock[])[0];
    if (first && first.kernel.header.height !== expectation.from) throw new Error('chain check: wrong height');
    if (first && expectation.prev_hash !== null && first.kernel.header.prevBlockDigest !== expectation.prev_hash) throw new Error(`${NOT_LINKED}: block ${expectation.from}`);
    const out = (blocks as RpcWalletBlock[]).map((b) => ({
      height: b.kernel.header.height,
      hash: b.proofLeaf,
      prev_hash: b.kernel.header.prevBlockDigest,
      timestamp_ms: b.kernel.header.timestamp,
      incoming: this.incoming.get(b.kernel.header.height) ?? [],
      spent: this.spent.get(b.kernel.header.height) ?? [],
      seen: (this.outputs.get(b.kernel.header.height) ?? []).filter((c) => expectation.watch.includes(c)),
    }));
    return { blocks: out, next_key_indices: { generation: this.nextKeyIndexAfter, ec_hybrid: 0, viewing: 0 } };
  }
}

const account: AccountRecord = {
  id: 'acc',
  network: 'regtest',
  createdAt: 0,
  birthdayHeight: 3,
  envelope: { version: 1, kdf: { name: 'argon2id', mKib: 8, tCost: 1, pCost: 1, salt: 'A' }, wrappedContentKey: { iv: 'A', ciphertext: 'A' }, seed: { iv: 'A', ciphertext: 'A' } },
  address0: 'x',
  nextKeyIndices: { generation: 1, ec_hybrid: 0, viewing: 0 },
  backupConfirmed: true,
};

let db: VaultDb;
let vault: TestEngine;
let view: ReturnType<typeof chainView>;
afterEach(() => {
  forgetBatchSize();
  vault?.close();
  db?.close();
  indexedDB.deleteDatabase('neptune-vault');
});

/** A wallet whose chain would not move and is being rebuilt from the chain. */
function setupRebuilding() {
  return setup({ rebuild: true });
}

async function setup(options: { rebuild?: boolean } = {}) {
  db = await openVaultDb();
  await db.put('accounts', account);
  const node = new FakeNode();
  const core = new FakeCore();
  vault = await testEngine({
    scanBlocks: (op) => core.scanBlocks(op),
    checkBranch: (op) => core.checkBranch(op),
    announcementFlags: () => '[]',
    absoluteIndexSets: () => core.absoluteIndexSets(),
  });
  vault.unlock();
  await vault.store.storeOpen('acc');
  // The wallet as the app moves it over on unlocking: its chain, from nothing.
  if (options.rebuild) await vault.store.storeRebuild('acc', { accounts: [account] });
  else await vault.store.storeMigrate('acc', CHAIN_PARTS, { accounts: [account] });
  view = chainView(vault, db, 'acc');
  const engine = new SyncEngine(db, node as unknown as NodeClient, vault.store as unknown as WalletCore, 'acc', { batchSize: 4, keepBlocks: 100 });
  return { node, core, engine };
}

describe('sync engine', () => {
  it('scans from the birthday in batches and records incoming funds', async () => {
    const { node, core, engine } = await setup();
    node.extendTo(10);
    core.incoming.set(5, [utxo('u1', 5, '2')]);
    core.nextKeyIndexAfter = 2;

    const result = await engine.syncOnce();
    expect(result.phase).toBe('done');
    expect(result.syncedHeight).toBe(10);
    expect(node.getBlocksCalls).toEqual([[3, 6], [7, 10]]);
    const utxos = await view.getAllFromIndex('utxos', 'byAccount', 'acc');
    expect(utxos).toHaveLength(1);
    expect(utxos[0].amount).toBe('2');
    expect(utxos[0].spentHeight).toBeNull();
    const history = await view.getAllFromIndex('history', 'byAccount', 'acc');
    expect(history.map((h) => [h.kind, h.status, h.height])).toEqual([['received', 'confirmed', 5]]);
    expect((await view.get('accounts', 'acc'))?.nextKeyIndices).toEqual({ generation: 2, ec_hybrid: 0, viewing: 0 });
    expect((await view.get('syncState', 'acc'))?.syncedHash).toBe('hash-10');
  });

  it('marks spends and confirms the pending send that reserved the input', async () => {
    const { node, core, engine } = await setup();
    node.extendTo(6);
    core.incoming.set(4, [utxo('u1', 4, '5')]);
    await engine.syncOnce();

    // The app reserved u1 for a pending send.
    const u = (await view.get('utxos', 'acc:u1'))!;
    await view.put('utxos', { ...u, pendingTxid: 'tx-1' });
    await view.put('history', { key: 'acc:sent:tx-1', accountId: 'acc', kind: 'sent', status: 'pending', txid: 'tx-1', amountNau: '1', feeNau: '0', timestampMs: 0, height: null, inputHashes: ['u1'], recipient: 'r', error: null });

    node.extendTo(8);
    core.spent.set(8, ['u1']);
    await engine.syncOnce();
    const spent = (await view.get('utxos', 'acc:u1'))!;
    expect(spent.spentHeight).toBe(8);
    expect(spent.spentTxid).toBe('tx-1');
    const sent = (await view.get('history', 'acc:sent:tx-1'))!;
    expect(sent.status).toBe('confirmed');
    expect(sent.height).toBe(8);
  });

  it('confirms a send by its own outputs, and fails it when its coins were spent by another transaction', async () => {
    const { node, core, engine } = await setup();
    node.extendTo(6);
    core.incoming.set(4, [utxo('u1', 4, '5'), utxo('u2', 4, '3'), utxo('u3', 4, '2')]);
    await engine.syncOnce();
    const reserve = async (hash: string, txid: string) => view.put('utxos', { ...(await view.get('utxos', `acc:${hash}`))!, pendingTxid: txid });
    const pending = (txid: string, inputs: string[], commitment: string) =>
      view.put('history', { key: `acc:sent:${txid}`, accountId: 'acc', kind: 'sent', status: 'pending', txid, amountNau: '1', feeNau: '0', timestampMs: 0, height: null, inputHashes: inputs, recipient: 'r', error: null, outputs: [{ commitment, role: 'recipient' }] });
    await reserve('u1', 'tx-mine');
    await pending('tx-mine', ['u1'], 'out-mine');
    await reserve('u2', 'tx-lost');
    await reserve('u3', 'tx-lost');
    await pending('tx-lost', ['u2', 'u3'], 'out-lost');

    // Block 8 spends u1 and u2. It carries tx-mine's output; u2 went to a
    // transaction from another device, so tx-lost never happened.
    node.extendTo(8);
    core.spent.set(8, ['u1', 'u2']);
    core.outputs.set(8, ['out-mine', 'someone-else']);
    await engine.syncOnce();
    expect(core.expectations.at(-1)?.watch.sort()).toEqual(['out-lost', 'out-mine']);

    expect((await view.get('history', 'acc:sent:tx-mine'))?.status).toBe('confirmed');
    const lost = (await view.get('history', 'acc:sent:tx-lost'))!;
    expect(lost.status).toBe('failed');
    expect(lost.error).toMatch(/spent by another transaction/);
    // The coin it lost is spent, by nobody this device knows; the other is free again.
    expect(await view.get('utxos', 'acc:u2')).toMatchObject({ spentHeight: 8, spentTxid: null, pendingTxid: null });
    expect(await view.get('utxos', 'acc:u3')).toMatchObject({ spentHeight: null, pendingTxid: null });
    // And the spend shows as one made elsewhere.
    expect((await view.get('history', 'acc:spent:8'))?.inputHashes).toEqual(['u2']);
  });

  it('refuses a node on another network before touching anything', async () => {
    const { node, core, engine } = await setup();
    node.extendTo(6);
    core.incoming.set(4, [utxo('u1', 4, '5')]);
    await engine.syncOnce();
    const other = new FakeNode();
    other.networkName = 'main';
    other.extendTo(2);
    const wrong = new SyncEngine(db, other as unknown as NodeClient, vault.store as unknown as WalletCore, 'acc', { batchSize: 4, keepBlocks: 100 });
    const result = await wrong.syncOnce();
    expect(result.phase).toBe('error');
    expect(result.message).toMatch(/^This node runs Mainnet, and this wallet is on Regtest. /);
    expect(await view.get('utxos', 'acc:u1')).toBeDefined();
    expect((await view.get('accounts', 'acc'))?.birthdayHeight).toBe(3);
  });

  it('rolls back when the next block does not follow the last one scanned, though the node called it canonical', async () => {
    const { node, core, engine } = await setup();
    node.extendTo(8);
    core.incoming.set(7, [utxo('orphaned', 7, '1')]);
    await engine.syncOnce();

    // The reorganisation lands between the canonical check and the fetch.
    node.forkAbove(6, 10);
    node.staleCanonicalAnswers = 1;
    core.incoming.clear();
    const result = await engine.syncOnce();
    expect(result.phase).toBe('done');
    expect(result.syncedHeight).toBe(10);
    expect(await view.get('utxos', 'acc:orphaned')).toBeUndefined();
    const blocks = await view.getAllFromIndex('blocks', 'byAccountHeight', IDBKeyRange.bound(['acc', 0], ['acc', Infinity]));
    expect(blocks.map((b) => b.hash)).toEqual(['hash-3', 'hash-4', 'hash-5', 'hash-6', 'fork-7', 'fork-8', 'fork-9', 'fork-10']);
  });

  it('records a spend made elsewhere as a send, with what came back as change', async () => {
    const { node, core, engine } = await setup();
    node.extendTo(6);
    core.incoming.set(4, [utxo('u1', 4, '5')]);
    await engine.syncOnce();

    node.extendTo(8);
    core.spent.set(8, ['u1']);
    core.incoming.set(8, [utxo('change', 8, '4', 7), utxo('gift', 8, '9')]);
    await engine.syncOnce();
    const sent = (await view.get('history', 'acc:spent:8'))!;
    expect(sent.kind).toBe('sent');
    expect(sent.txid).toBe('');
    expect(sent.height).toBe(8);
    expect(BigInt(sent.amountNau)).toBe(BigInt(utxo('u1', 4, '5').amount_nau) - BigInt(utxo('change', 8, '4').amount_nau));
    expect(sent.changeNau).toBe(utxo('change', 8, '4').amount_nau);
    expect(sent.outputs?.map((o: { commitment: string }) => o.commitment)).toEqual([]);
    expect(sent.inputHashes).toEqual(['u1']);

    // A rewind below the block drops the row again.
    await engine.rollBack(7, null);
    expect(await view.get('history', 'acc:spent:8')).toBeUndefined();
  });

  it('rolls back to the last canonical block after a reorg and rescans', async () => {
    const { node, core, engine } = await setup();
    node.extendTo(8);
    core.incoming.set(7, [utxo('orphaned', 7, '1')]);
    await engine.syncOnce();
    expect(await view.get('utxos', 'acc:orphaned')).toBeDefined();

    node.forkAbove(6, 9);
    core.incoming.clear();
    core.incoming.set(9, [utxo('fresh', 9, '3')]);
    const result = await engine.syncOnce();
    expect(result.syncedHeight).toBe(9);
    expect(await view.get('utxos', 'acc:orphaned')).toBeUndefined();
    expect(await view.get('history', 'acc:recv:orphaned')).toBeUndefined();
    expect(await view.get('utxos', 'acc:fresh')).toBeDefined();
    expect((await view.get('syncState', 'acc'))?.syncedHash).toBe('fork-9');
    const blocks = await view.getAllFromIndex('blocks', 'byAccountHeight', IDBKeyRange.bound(['acc', 0], ['acc', Infinity]));
    expect(blocks.map((b) => b.hash)).toEqual(['hash-3', 'hash-4', 'hash-5', 'hash-6', 'fork-7', 'fork-8', 'fork-9']);
  });

  it('sets an unknown start height to the tip at first sync', async () => {
    const { node, engine } = await setup();
    await view.put('accounts', { ...(await view.get('accounts', 'acc'))!, birthdayHeight: 0 });
    node.extendTo(9);
    await engine.syncOnce();
    expect((await view.get('accounts', 'acc'))?.birthdayHeight).toBe(9);
    expect(node.getBlocksCalls).toEqual([[9, 9]]);
  });

  it('clamps a start height above the tip to the tip', async () => {
    const { node, engine } = await setup();
    await view.put('accounts', { ...(await view.get('accounts', 'acc'))!, birthdayHeight: 500 });
    node.extendTo(9);
    const result = await engine.syncOnce();
    expect((await view.get('accounts', 'acc'))?.birthdayHeight).toBe(9);
    expect(result.syncedHeight).toBe(9);
    expect(node.getBlocksCalls).toEqual([[9, 9]]);
  });

  it('fast restore scans the flagged blocks, then the blocks that spent what it found', async () => {
    const { node, core, engine } = await setup();
    await view.put('accounts', { ...account, birthdayHeight: 0, restore: 'fast' });
    node.extendTo(20);
    core.incoming.set(5, [utxo('a', 5, '10')]);
    core.incoming.set(12, [utxo('b', 12, '3')]);
    core.spent.set(15, ['a']);
    node.flagHeights = [12, 5];
    node.spendHeights.set('a', [15]);

    const result = await engine.syncOnce();
    expect(result.phase).toBe('done');
    // Round one: the flagged blocks in order. Round two: where coin a was
    // spent. Then nothing new, and the ordinary scan walks the last ten
    // blocks, so there are block records to measure a reorganisation by.
    expect(node.getBlocksCalls).toEqual([
      [5, 5],
      [12, 12],
      [15, 15],
      [11, 14],
      [15, 18],
      [19, 20],
    ]);
    // Walking over blocks 12 and 15 a second time changed nothing.
    expect((await view.get('utxos', 'acc:a'))?.spentHeight).toBe(15);
    expect((await view.get('utxos', 'acc:b'))?.spentHeight).toBeNull();
    expect((await view.get('syncState', 'acc'))?.syncedHeight).toBe(20);
    expect((await view.get('syncState', 'acc'))?.syncedHash).toBe('hash-20');
    const after = await view.get('accounts', 'acc');
    expect(after?.restore).toBeUndefined();
    expect(after?.birthdayHeight).toBe(5);

    // The ordinary pass takes over from the tip.
    node.extendTo(22);
    await engine.syncOnce();
    expect(node.getBlocksCalls.slice(6)).toEqual([[21, 22]]);
  });

  it('fast restore looks again at a block that spent a coin it only found later', async () => {
    const { node, core, engine } = await setup();
    await view.put('accounts', { ...account, birthdayHeight: 0, restore: 'fast' });
    node.extendTo(40);
    // Coin x sits on a key the first round does not ask about. Block 15
    // spends it and pays change to the main key, so round one scans 15 for
    // the change, before x is known.
    core.incoming.set(5, [utxo('x', 5, '10')]);
    core.incoming.set(15, [utxo('change', 15, '4', 14)]);
    core.spent.set(15, ['x']);
    node.flagRounds = [[15], [15, 5], [15, 5]];
    node.spendHeights.set('x', [15]);

    const result = await engine.syncOnce();
    expect(result.phase).toBe('done');
    expect(node.getBlocksCalls.slice(0, 3)).toEqual([[15, 15], [5, 5], [15, 15]]);
    expect((await view.get('utxos', 'acc:x'))?.spentHeight).toBe(15);
    expect((await view.get('utxos', 'acc:change'))?.spentHeight).toBeNull();
  });

  it('a block written again keeps what is known about its coins, and a coin written afresh is held again by the send that spends it', async () => {
    const { node, core, engine } = await setup();
    node.extendTo(8);
    core.incoming.set(4, [utxo('early', 4, '5')]);
    core.incoming.set(7, [utxo('late', 7, '2')]);
    core.spent.set(6, ['early']);
    await engine.syncOnce();
    expect((await view.get('utxos', 'acc:early'))?.spentHeight).toBe(6);
    await view.put('utxos', { ...(await view.get('utxos', 'acc:late'))!, pendingTxid: 'tx-p' });
    await view.put('history', { key: 'acc:sent:tx-p', accountId: 'acc', kind: 'sent', status: 'pending', txid: 'tx-p', amountNau: '1', feeNau: '0', timestampMs: 0, height: null, inputHashes: ['late'], recipient: 'r', error: null });

    // A reorganisation above block 6 removes coin "late"; the new chain has it again in block 7.
    node.forkAbove(6, 9);
    await engine.syncOnce();
    expect((await view.get('utxos', 'acc:late'))?.pendingTxid).toBe('tx-p');
    expect((await view.get('utxos', 'acc:early'))?.spentHeight).toBe(6);
  });

  it('never lowers the start height or drops the local view on a node\'s say-so', async () => {
    const { node, core, engine } = await setup();
    node.extendTo(10);
    core.incoming.set(5, [utxo('u1', 5, '2')]);
    await engine.syncOnce();

    // A node whose chain is shorter than what this wallet has scanned.
    const stale = new FakeNode();
    stale.extendTo(2);
    const low = await new SyncEngine(db, stale as unknown as NodeClient, vault.store as unknown as WalletCore, 'acc', { batchSize: 4, keepBlocks: 100 }).syncOnce();
    expect(low.phase).toBe('error');
    expect(low.message).toMatch(/below block 10/);
    expect((await view.get('accounts', 'acc'))?.birthdayHeight).toBe(3);

    // A node that knows none of this wallet's blocks.
    const stranger = new FakeNode();
    stranger.extendTo(12);
    stranger.canonical.clear();
    const lost = await new SyncEngine(db, stranger as unknown as NodeClient, vault.store as unknown as WalletCore, 'acc', { batchSize: 4, keepBlocks: 100 }).syncOnce();
    expect(lost.phase).toBe('error');
    expect(lost.message).toMatch(/None of the blocks/);
    expect(await view.get('utxos', 'acc:u1')).toBeDefined();
    expect((await view.get('syncState', 'acc'))?.syncedHeight).toBe(10);
  });

  it('finds the fork by halving, not by walking down', async () => {
    const { node, core, engine } = await setup();
    node.extendTo(90);
    await engine.syncOnce();
    node.forkAbove(10, 95);
    core.heavier = true;
    node.canonicalQuestions = 0;
    const result = await engine.syncOnce();
    expect(result.syncedHeight).toBe(95);
    // 87 stored blocks below the tip: the tip, then about seven halvings.
    expect(node.canonicalQuestions).toBeLessThan(12);
    const blocks = await view.getAllFromIndex('blocks', 'byAccountHeight', IDBKeyRange.bound(['acc', 0], ['acc', Infinity]));
    expect(blocks.find((b) => b.height === 10)?.hash).toBe('hash-10');
    expect(blocks.find((b) => b.height === 11)?.hash).toBe('fork-11');
  });

  it('follows a reorganisation of up to ten blocks on the node\'s word', async () => {
    const { node, core, engine } = await setup();
    node.extendTo(30);
    await engine.syncOnce();
    node.forkAbove(20, 31);
    const result = await engine.syncOnce();
    expect(result.phase).toBe('done');
    expect((await view.get('syncState', 'acc'))?.syncedHash).toBe('fork-31');
    expect(core.branchChecks).toEqual([]);
  });

  it('follows a deeper one only once the node shows a chain with more work', async () => {
    const { node, core, engine } = await setup();
    node.extendTo(30);
    core.incoming.set(25, [utxo('recent', 25, '2')]);
    await engine.syncOnce();

    // The node says the last 12 blocks are gone, and shows nothing heavier in their place.
    node.forkAbove(18, 32);
    core.incoming.clear();
    const refused = await engine.syncOnce();
    expect(refused.phase).toBe('error');
    expect(refused.message).toMatch(/^The node says the last 12 blocks this wallet scanned are no longer on its chain, but it did not show a chain with more work in their place\. Nothing was changed\./);
    expect(core.branchChecks).toEqual([[19, 22], [23, 26], [27, 30], [31, 32]]);
    expect(await view.get('utxos', 'acc:recent')).toBeDefined();
    expect((await view.get('syncState', 'acc'))?.syncedHash).toBe('hash-30');

    core.heavier = true;
    const followed = await engine.syncOnce();
    expect(followed.phase).toBe('done');
    expect(await view.get('utxos', 'acc:recent')).toBeUndefined();
    expect((await view.get('syncState', 'acc'))?.syncedHash).toBe('fork-32');
  });

  it('never goes back to before its start on the node\'s word', async () => {
    const { node, core } = await setup();
    node.extendTo(30);
    core.incoming.set(5, [utxo('u1', 5, '2')]);
    // Keeping only the newest block leaves none below it to go back to.
    const engine = new SyncEngine(db, node as unknown as NodeClient, vault.store as unknown as WalletCore, 'acc', { batchSize: 4, keepBlocks: 1 });
    await engine.syncOnce();
    node.forkAbove(29, 31);
    const result = await engine.syncOnce();
    expect(result.phase).toBe('error');
    expect(result.message).toMatch(/keeps no older block to go back to\. Nothing was changed\./);
    expect(await view.get('utxos', 'acc:u1')).toBeDefined();
    expect((await view.get('syncState', 'acc'))?.syncedHeight).toBe(30);
  });

  it('is not up to date when the node does not hand over the blocks up to its newest', async () => {
    const { node, engine } = await setup();
    node.extendTo(10);
    await engine.syncOnce();
    node.extendTo(14);
    node.getBlocks = async () => [];
    const result = await engine.syncOnce();
    expect(result.phase).toBe('error');
    expect(result.message).toBe('The node says its newest block is 14, but it did not send the blocks after block 10, so this wallet is not up to date. Try again later, or choose another node in Settings, Advanced.');
    expect(result.syncedHeight).toBe(10);
  });

  it('fast restore says so on a node without the index, and stays pending', async () => {
    const { node, engine } = await setup();
    await view.put('accounts', { ...account, birthdayHeight: 0, restore: 'fast' });
    node.extendTo(5);
    node.noIndex = true;
    const result = await engine.syncOnce();
    expect(result.phase).toBe('error');
    expect(result.message).toMatch(/does not support fast restore/);
    expect((await view.get('accounts', 'acc'))?.restore).toBe('fast');
    expect(node.getBlocksCalls).toEqual([]);
  });

  it('stops after the batch in flight, leaving that batch unwritten', async () => {
    const { node, engine } = await setup();
    node.extendTo(20);
    const fetchBlocks = node.getBlocksRaw.bind(node);
    node.getBlocksRaw = async (from, to) => {
      const response = await fetchBlocks(from, to);
      // Stop while the second batch is in flight.
      if (node.getBlocksCalls.length === 2) void engine.stop();
      return response;
    };
    const result = await engine.syncOnce();
    expect(result.phase).toBe('scanning');
    expect(node.getBlocksCalls).toEqual([
      [3, 6],
      [7, 10],
    ]);
    expect((await view.get('syncState', 'acc'))?.syncedHeight).toBe(6);
    // A later pass on the same engine runs to the tip.
    node.getBlocksRaw = fetchBlocks;
    expect((await engine.syncOnce()).phase).toBe('done');
    expect((await view.get('syncState', 'acc'))?.syncedHeight).toBe(20);
  });

  it('a rebuild restores through the coin index when the node has one', async () => {
    const { node, core, engine } = await setupRebuilding();
    node.extendTo(20);
    core.incoming.set(12, [utxo('b', 12, '3')]);
    node.flagHeights = [12];
    const result = await engine.syncOnce();
    expect(result.phase).toBe('done');
    expect(node.getBlocksCalls[0]).toEqual([12, 12]);
    expect(await view.get('utxos', 'acc:b')).toBeDefined();
    const after = await view.get('accounts', 'acc');
    expect(after.restore).toBeUndefined();
    // Handed over ten below the tip; the start moves down to that, or to the lowest block that mattered.
    expect(after.birthdayHeight).toBe(11);
  });

  it('a rebuild on a node without a coin index carries on as a plain scan from the start, rather than stopping', async () => {
    const { node, core, engine } = await setupRebuilding();
    node.extendTo(8);
    node.noIndex = true;
    core.incoming.set(5, [utxo('u1', 5, '2')]);
    const result = await engine.syncOnce();
    expect(result.phase).toBe('done');
    expect(result.syncedHeight).toBe(8);
    expect(node.getBlocksCalls[0]).toEqual([3, 6]);
    expect(await view.get('utxos', 'acc:u1')).toBeDefined();
    expect((await view.get('accounts', 'acc')).restore).toBeUndefined();
  });

  it('a fast restore a person asked for still stops and says so on a node without an index', async () => {
    const { node, engine } = await setup();
    await view.put('accounts', { ...account, restore: 'fast' });
    node.extendTo(8);
    node.noIndex = true;
    const result = await engine.syncOnce();
    expect(result.phase).toBe('error');
    expect(result.message).toMatch(/does not support fast restore/);
  });

  it('starts a wallet made while the node was unreachable at the block of a day before it was made', async () => {
    const { node, engine } = await setup();
    await view.put('accounts', { ...(await view.get('accounts', 'acc'))!, birthdayHeight: 0, createdAt: 10 * 86400_000 });
    node.extendTo(9);
    let asked = 0;
    (node as unknown as { heightForDate: (d: number) => Promise<number> }).heightForDate = async (d) => {
      asked = d;
      return 5;
    };
    await engine.syncOnce();
    expect(asked).toBe(9 * 86400_000);
    expect((await view.get('accounts', 'acc'))?.birthdayHeight).toBe(5);
    expect(node.getBlocksCalls[0]).toEqual([5, 8]);
  });

  it('releases a send once a block it scanned is three days past it', async () => {
    const { node, core, engine } = await setup();
    node.extendTo(6);
    core.incoming.set(4, [utxo('u1', 4, '5')]);
    await engine.syncOnce();
    const u = (await view.get('utxos', 'acc:u1'))!;
    await view.put('utxos', { ...u, pendingTxid: 'tx-1' });
    await view.put('history', { key: 'acc:sent:tx-1', accountId: 'acc', kind: 'sent', status: 'pending', txid: 'tx-1', amountNau: '1', feeNau: '0', timestampMs: 1000, height: null, inputHashes: ['u1'], recipient: 'r', error: null, stampMs: 1000 });

    const day = 86400_000;
    node.times.set(7, 1000 + 3 * day + 2 * 3600_000);
    node.extendTo(7);
    const result = await engine.syncOnce();
    expect(result.expired).toEqual(['tx-1']);
    const sent = (await view.get('history', 'acc:sent:tx-1'))!;
    expect(sent.status).toBe('failed');
    expect(sent.error).toMatch(/^No block took it within three days/);
    expect((await view.get('utxos', 'acc:u1'))?.pendingTxid).toBeNull();
  });

  it('expires nothing on a time the node only claims', async () => {
    const { node, core, engine } = await setup();
    node.extendTo(6);
    core.incoming.set(4, [utxo('u1', 4, '5')]);
    await engine.syncOnce();
    const u = (await view.get('utxos', 'acc:u1'))!;
    await view.put('utxos', { ...u, pendingTxid: 'tx-1' });
    await view.put('history', { key: 'acc:sent:tx-1', accountId: 'acc', kind: 'sent', status: 'pending', txid: 'tx-1', amountNau: '1', feeNau: '0', timestampMs: 1000, height: null, inputHashes: ['u1'], recipient: 'r', error: null, stampMs: 1000 });

    // Its newest block, it says, is a month on; the block it sends is not.
    node.extendTo(7);
    node.tipHeader = async () => ({ height: node.tip, prevBlockDigest: node.hashAt(node.tip - 1), timestamp: 1000 + 30 * 86400_000, difficulty: '1' });
    const result = await engine.syncOnce();
    expect(result.phase).toBe('done');
    expect(result.expired).toBeUndefined();
    expect((await view.get('history', 'acc:sent:tx-1'))?.status).toBe('pending');
    expect((await view.get('utxos', 'acc:u1'))?.pendingTxid).toBe('tx-1');
  });

  it('asks for fewer blocks at once when the node is too slow, and pauses when even one is too much', async () => {
    const { node, engine } = await setup();
    node.extendTo(10);
    const fetch = node.getBlocksRaw.bind(node);
    node.getBlocksRaw = async (from: number, to: number) => {
      if (to > from) {
        node.getBlocksCalls.push([from, to]);
        throw new NodeError('The node did not answer within 120 s.', 'timeout', 'wallet_getBlocks');
      }
      return fetch(from, to);
    };
    const result = await engine.syncOnce();
    expect(result.phase).toBe('done');
    expect(node.getBlocksCalls.slice(0, 3)).toEqual([[3, 6], [3, 4], [3, 3]]);

    node.extendTo(12);
    node.getBlocksRaw = async () => {
      throw new NodeError('The node did not answer within 120 s.', 'timeout', 'wallet_getBlocks');
    };
    const slow = await engine.syncOnce();
    expect([slow.phase, slow.nodeDown, slow.slow]).toEqual(['error', true, true]);
    expect(slow.message).toMatch(/too slow to reach from here/);
  });

  it('asks for the next batch while one is scanned, one request at a time and none past the tip', async () => {
    const { node, core, engine } = await setup();
    node.extendTo(14);
    const fetchBlocks = node.getBlocksRaw.bind(node);
    const asked: Array<[number, number]> = [];
    let out = 0;
    let mostOut = 0;
    node.getBlocksRaw = async (from, to) => {
      asked.push([from, to]);
      out += 1;
      mostOut = Math.max(mostOut, out);
      await new Promise((r) => setTimeout(r, 5));
      out -= 1;
      return fetchBlocks(from, to);
    };
    // What the node had been asked for by the time each batch was scanned.
    const askedByScan: Array<Array<[number, number]>> = [];
    const scan = core.scanBlocks.bind(core);
    core.scanBlocks = async (op) => {
      askedByScan.push([...asked]);
      return scan(op);
    };

    const result = await engine.syncOnce();
    expect([result.phase, result.syncedHeight]).toEqual(['done', 14]);
    expect(askedByScan).toEqual([
      [[3, 6], [7, 10]],
      [[3, 6], [7, 10], [11, 14]],
      [[3, 6], [7, 10], [11, 14]],
    ]);
    expect(mostOut).toBe(1);
    // Scanned in order, each batch held against the last block of the one before.
    expect(core.expectations.map((e) => [e.from, e.to])).toEqual([[3, 6], [7, 10], [11, 14]]);
    expect(core.expectations.slice(1).map((e) => e.prev_hash)).toEqual(['hash-6', 'hash-10']);
  });

  it('asks again, for fewer blocks, for a batch fetched ahead that the node was too slow to send', async () => {
    const { node, core, engine } = await setup();
    node.extendTo(14);
    const fetchBlocks = node.getBlocksRaw.bind(node);
    let calls = 0;
    node.getBlocksRaw = async (from, to) => {
      calls += 1;
      if (calls === 2) {
        node.getBlocksCalls.push([from, to]);
        throw new NodeError('The node did not answer within 120 s.', 'timeout', 'wallet_getBlocks');
      }
      return fetchBlocks(from, to);
    };
    const result = await engine.syncOnce();
    expect([result.phase, result.syncedHeight]).toEqual(['done', 14]);
    expect(node.getBlocksCalls).toEqual([[3, 6], [7, 10], [7, 8], [9, 10], [11, 12], [13, 14]]);
    expect(core.expectations.map((e) => [e.from, e.to])).toEqual([[3, 6], [7, 8], [9, 10], [11, 12], [13, 14]]);
  });

  it('drops the batch fetched ahead when the chain moves under the one before it', async () => {
    const { node, core, engine } = await setup();
    node.extendTo(8);
    await engine.syncOnce();

    // The reorganisation lands between the canonical check and the fetch.
    node.forkAbove(6, 16);
    node.staleCanonicalAnswers = 1;
    node.getBlocksCalls = [];
    core.expectations = [];
    const fetchBlocks = node.getBlocksRaw.bind(node);
    const cut = new Map<string, AbortSignal | undefined>();
    node.getBlocksRaw = async (from, to, unwanted) => {
      cut.set(`${from}-${to}`, unwanted);
      return fetchBlocks(from, to);
    };
    const result = await engine.syncOnce();
    expect([result.phase, result.syncedHeight]).toEqual(['done', 16]);
    expect(node.getBlocksCalls).toEqual([[9, 12], [13, 16], [7, 10], [11, 14], [15, 16]]);
    // The batch asked for ahead of the one that did not link was cut, and never scanned.
    expect([...cut].filter(([, signal]) => signal?.aborted).map(([range]) => range)).toEqual(['13-16']);
    expect(core.expectations.map((e) => [e.from, e.to])).toEqual([[9, 12], [7, 10], [11, 14], [15, 16]]);
    const blocks = await view.getAllFromIndex('blocks', 'byAccountHeight', IDBKeyRange.bound(['acc', 0], ['acc', Infinity]));
    expect(blocks.map((b) => b.hash)).toEqual(['hash-3', 'hash-4', 'hash-5', 'hash-6', ...Array.from({ length: 10 }, (_, i) => `fork-${i + 7}`)]);
  });

  it('goes on from where a short answer ended, not from the batch fetched ahead of it', async () => {
    const { node, core, engine } = await setup();
    node.extendTo(10);
    const fetchBlocks = node.getBlocksRaw.bind(node);
    const cut = new Map<string, AbortSignal | undefined>();
    node.getBlocksRaw = async (from, to, unwanted) => {
      cut.set(`${from}-${to}`, unwanted);
      // The node sends two blocks of the first four asked for.
      if (from === 3 && to === 6) {
        node.getBlocksCalls.push([from, to]);
        return JSON.stringify({ jsonrpc: '2.0', id: 1, result: { blocks: await node.getBlocks(3, 4) } });
      }
      return fetchBlocks(from, to);
    };
    const result = await engine.syncOnce();
    expect([result.phase, result.syncedHeight]).toEqual(['done', 10]);
    expect(node.getBlocksCalls).toEqual([[3, 6], [7, 10], [5, 8], [9, 10]]);
    expect([...cut].filter(([, signal]) => signal?.aborted).map(([range]) => range)).toEqual(['7-10']);
    expect(core.expectations.map((e) => [e.from, e.to, e.prev_hash]).slice(1)).toEqual([
      [5, 8, 'hash-4'],
      [9, 10, 'hash-8'],
    ]);
    const blocks = await view.getAllFromIndex('blocks', 'byAccountHeight', IDBKeyRange.bound(['acc', 0], ['acc', Infinity]));
    expect(blocks.map((b) => b.height)).toEqual([3, 4, 5, 6, 7, 8, 9, 10]);
  });

  it('cuts the request made ahead when the pass ends on an error', async () => {
    const { node, core, engine } = await setup();
    node.extendTo(14);
    const fetchBlocks = node.getBlocksRaw.bind(node);
    const cut = new Map<string, AbortSignal | undefined>();
    node.getBlocksRaw = async (from, to, unwanted) => {
      cut.set(`${from}-${to}`, unwanted);
      // The batch asked for ahead is still out when the scan before it fails.
      if (from === 7) await new Promise((r) => unwanted?.addEventListener('abort', r));
      return fetchBlocks(from, to);
    };
    core.scanBlocks = async () => {
      throw new Error('the scan failed');
    };
    const result = await engine.syncOnce();
    expect([result.phase, result.message]).toEqual(['error', 'the scan failed']);
    expect(cut.get('7-10')?.aborted).toBe(true);
    expect(await view.getAllFromIndex('blocks', 'byAccountHeight', IDBKeyRange.bound(['acc', 0], ['acc', Infinity]))).toEqual([]);
  });

  it('says a full storage is a full storage', async () => {
    const { node, core, engine } = await setup();
    node.extendTo(5);
    core.scanBlocks = async () => {
      throw new Error('QuotaExceededError: The quota has been exceeded.');
    };
    const result = await engine.syncOnce();
    expect(result.message).toBe(STORAGE_FULL);
  });

  it('reports node errors without corrupting state', async () => {
    const { node, engine } = await setup();
    node.extendTo(5);
    node.getBlocks = async () => {
      throw new Error('boom');
    };
    const result = await engine.syncOnce();
    expect(result.phase).toBe('error');
    expect(result.message).toContain('boom');
    expect(await view.get('syncState', 'acc')).toBeUndefined();
  });
});
