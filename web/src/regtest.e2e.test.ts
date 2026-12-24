// The wallet against a real neptune-core node on Regtest, a private chain on
// this machine: receive, send, and an NPT cheque made, cashed and looked up
// again. Mock proofs, since Regtest nodes take no others; all else is what
// the app runs. Skipped unless REGTEST_NODE names the node
// (.github/workflows/regtest.yml starts one).

import 'fake-indexeddb/auto';

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { cashCheque, findCheque, type CashDeps } from './app/cheques';
import { nextJoin } from './app/joinCoins';
import { lookUpName, nameClaim } from './app/names';
import { SendService } from './app/send';
import { AccountService } from './app/accounts';
import { EngineHost } from './backend/browser/engineHost';
import type { GuestWallet, KeyKind, LedgerOp, Prover, WalletChange, WalletCore, WalletPart } from './backend/types';
import { NodeClient } from './node/rpc';
import { openVaultDb, type HistoryRecord , type UtxoRecord } from './storage/db';
import { LogStore } from './storage/logStore';
import { SyncEngine } from './wallet/sync';

const url = process.env.REGTEST_NODE;
const NPT = 4n * 10n ** 30n;
type CoreModule = typeof import('../public/wasm/core/vault_core');

const cli = (...args: string[]) => {
  try {
    return execFileSync(process.env.NEPTUNE_CLI!, [...(process.env.NEPTUNE_CLI_ARGS ?? '').split(' '), ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (e) {
    const { stdout, stderr } = e as { stdout: string; stderr: string };
    throw new Error(`neptune-cli ${args[0]}: ${stdout}\n${stderr}`);
  }
};
/** Tenths of an NPT at most, in nau. */
const nau = (npt: string) => ((BigInt(Math.round(Number(npt) * 10)) * NPT) / 10n).toString();
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The wallet worker's answers, given on this thread (backend/browser/walletWorker.ts). */
export function wholeCore(m: CoreModule, name: string): WalletCore {
  let account: InstanceType<CoreModule['Account']> | null = null;
  const open = () => {
    if (!account) throw new Error('wallet is locked');
    return account;
  };
  const store = LogStore.open(name);
  const host = new EngineHost(m, () => store, () => account);
  const plan = (made: ReturnType<InstanceType<CoreModule['Account']>['build_send']>) => ({ witness: made.witness(), kernel: made.kernel(), summary: JSON.parse(made.summary()) });
  return {
    generatePhrase: async () => m.generate_phrase(),
    deriveKey: async (password: Uint8Array, salt: Uint8Array, m_: number, t: number, p: number) => m.derive_key(password, salt, m_, t, p),
    parseAmount: async (text: string) => m.parse_amount(text),
    formatAmount: async (nau: string) => m.format_amount(nau),
    claimVersion: async (network: string, height: number) => m.claim_version(network, BigInt(height)),
    phraseProblem: async (words: string[]) => m.phrase_problem(words) ?? null,
    isValidAddress: async (text: string, network: string) => m.is_valid_address(text, network),
    unlock: async (phrase: string[], network: string, key?: Uint8Array) => {
      account = new m.Account(phrase, network);
      host.keep(key ? key.slice() : null);
    },
    lock: async () => {
      account = null;
      host.keep(null);
    },
    isUnlocked: async () => account !== null,
    address: async (kind: KeyKind, index: number) => open().address(kind, BigInt(index)),
    absoluteIndexSets: async (coins: unknown[]) => open().absolute_index_sets(JSON.stringify(coins)),
    planInputs: async (coins: unknown[], request: unknown, now: number) => JSON.parse(open().plan_inputs(JSON.stringify(coins), JSON.stringify(request), now)),
    buildSend: async (inputs: unknown[], snapshot: string, tip: string, request: unknown, now: number) => plan(open().build_send(JSON.stringify(inputs), snapshot, tip, JSON.stringify(request), now)),
    mockProofCollection: async (witness: Uint8Array) => m.mock_proof_collection(witness),
    assembleSubmission: async (kernel: Uint8Array, proof: Uint8Array) => JSON.parse(m.assemble_submission(kernel, proof)),
    storeOpen: (id: string) => host.open(id),
    storeMigrate: (id: string, parts: WalletPart[], dump: unknown) => host.migrate(id, parts, dump),
    storeRebuild: (id: string, dump: unknown) => host.rebuild(id, dump),
    storeRead: (id: string, part: WalletPart) => host.read(id, part),
    storeCommit: (id: string, changes: WalletChange[]) => host.commit(id, changes),
    storeRemove: (id: string) => host.remove(id),
    ledger: (id: string, op: LedgerOp) => host.ledger(id, op),
    checkChain: async (tip: string, network: string, now: number) => JSON.parse(m.check_chain(tip, network, now)),
    nameFlags: async (name: string) => m.name_flags(name),
    findName: async (blocks: string, name: string, network: string, expectation: unknown) => JSON.parse(m.find_name(blocks, name, network, JSON.stringify(expectation))),
    vaultNew: async (date: number, nau: string, height: number) => JSON.parse(open().vault_new(date, nau, height)),
    sharedKey: async () => open().shared_key(),
    sharedNew: async (need: number, amount: string, height: number, keys: string[]) => open().shared_new(need, amount, height, keys),
    sharedShow: async (text: string) => JSON.parse(open().shared_show(text)),
    sharedSpend: async (vault: string, to: string, fee: string) => open().shared_spend(vault, to, fee),
    sharedChoose: async (approval: string, used: number[]) => open().shared_choose(approval, new Uint32Array(used)),
    sharedApprove: async (approval: string, one: number) => open().shared_approve(approval, one),
    vault: (code: string) => ({
      announcementFlags: async () => m.vault_flags(code),
      scanBlocks: async (blocks: string, _next: unknown, expectation: unknown) => JSON.parse(m.vault_scan(code, blocks, JSON.stringify(expectation))),
      buildSend: async (inputs: unknown[], snapshot: string, tip: string, request: unknown, now: number) => plan(open().vault_build_send(code, JSON.stringify(inputs), snapshot, tip, JSON.stringify(request), now)),
    }),
    guest(phrase: string[], network: string): GuestWallet {
      const guest = new m.Account(phrase, network);
      return {
        address: async () => guest.address('generation', 0n),
        announcementFlags: async (next) => guest.announcement_flags(JSON.stringify(next)),
        scanBlocks: async (blocks, next, expectation) => JSON.parse(guest.scan_blocks(blocks, '[]', JSON.stringify(next), JSON.stringify(expectation))),
        buildSend: async (inputs, snapshot, tip, request, now) => plan(guest.build_send(JSON.stringify(inputs), snapshot, tip, JSON.stringify(request), now)),
      };
    },
  } as unknown as WalletCore;
}

const noProver = { prove: () => Promise.reject(new Error('no real proofs here')), cancel: () => undefined, defaultThreads: () => 1 } as unknown as Prover;

async function wallet(m: CoreModule, node: NodeClient, name: string) {
  const core = wholeCore(m, `e2e-${name}`);
  const db = await openVaultDb();
  const accounts = new AccountService(db, core, 60_000_000);
  const account = await accounts.createAccount(await core.generatePhrase(), 'password-for-a-test', 'regtest', 1);
  const sync = new SyncEngine(db, node, core, account.id);
  const held = async () => {
    const said = await sync.syncOnce();
    if ((said as { error?: unknown }).error) throw new Error(`sync: ${JSON.stringify(said)}`);
    const coins = (await core.storeRead!(account.id, 'utxos')) as { amountNau: string; spentHeight: number | null }[];
    return coins.filter((c) => c.spentHeight === null).reduce((sum, c) => sum + BigInt(c.amountNau), 0n);
  };
  const history = async () => (await core.storeRead!(account.id, 'history')) as HistoryRecord[];
  return { core, account, held, history, send: new SendService(node, core, noProver, account.id, 'regtest', 1, true) };
}

/** Mine until `done`, giving the node time to finish the proofs of what waits in between. */
async function mineUntil(what: string, done: () => Promise<boolean>): Promise<void> {
  for (let i = 0; i < 25; i++) {
    if (await done()) return;
    await pause(4000);
    cli('mine-blocks-to-wallet', '1');
    await pause(1000);
  }
  throw new Error(`never happened: ${what}`);
}

describe.skipIf(!url)('on a real node', () => {
  it('receives, sends, and makes, cashes and looks up a cheque', async () => {
    const m = (await import('../public/wasm/core/vault_core.js')) as CoreModule;
    m.initSync({ module: readFileSync(new URL('../public/wasm/core/vault_core_bg.wasm', import.meta.url)) });
    const node = new NodeClient(url!);
    const [ann, ben] = [await wallet(m, node, 'ann'), await wallet(m, node, 'ben')];

    cli('mine-blocks-to-wallet', '5');
    cli('send', '--accept-lustrations', await ann.core.address('generation', 0), '10', '0.1', 'abyss', 'on-chain', 'on-chain');
    await mineUntil('the first payment', async () => (await ann.held()) === 10n * NPT);
    console.log('E2E received 10');

    const nau01 = NPT / 10n;
    const pay = (recipient: string, amount: string) => ann.send.send({ payments: [{ recipient, amount, amount_nau: nau(amount) }], fee: '0.1', accept_lustration: true }, () => undefined);
    await pay(await ben.core.address('ec_hybrid', 0), '2');
    await mineUntil('an ordinary send', async () => (await ben.held()) === 2n * NPT && (await ann.held()) === 10n * NPT - (NPT * 21n) / 10n);
    expect((await ann.history()).find((h) => h.kind === 'sent')?.status).toBe('confirmed');
    console.log('E2E sent 2');

    const words = await ann.core.generatePhrase();
    const height = (await node.tipHeader()).height;
    const cheque = () => ann.core.guest!(words, 'regtest');
    const look = () => findCheque(node, ann.core, cheque(), height);
    expect(await look()).toMatchObject({ totalNau: 0n, everPaid: false });
    await pay(await cheque().address(), '3');
    await mineUntil('money on the cheque', async () => {
      await ann.held();
      return (await look()).totalNau === 3n * NPT;
    });
    console.log('E2E cheque holds 3');

    const deps: CashDeps = { node, core: ben.core, prover: noProver, network: 'regtest', mock: true };
    const fee = NPT / 10n;
    await cashCheque(deps, ben.core.guest!(words, 'regtest'), await look(), await ben.core.address('generation', 0), fee, () => undefined, true);
    await mineUntil('the cheque cashed', async () => (await ben.held()) === 5n * NPT - fee);
    expect(await look()).toEqual({ coins: [], totalNau: 0n, everPaid: true });
    console.log('E2E cheque cashed');

    // A name on the chain, then somebody else's later claim of it, which counts for nothing.
    const mine = await ann.core.address('viewing', 0);
    expect(await lookUpName(node, ben.core, 'ann', 'regtest')).toBeNull();
    await expect(pay(nameClaim('trap', await ben.core.address('viewing', 0)), '0.5')).rejects.toThrow('not yours');
    await pay(nameClaim('ann', mine), '0.5');
    await mineUntil('the name', async () => {
      await ann.held();
      return (await lookUpName(node, ben.core, 'ann', 'regtest'))?.address === mine;
    });
    await ben.send.send({ payments: [{ recipient: nameClaim('ann', await ben.core.address('viewing', 0)), amount: '0.5', amount_nau: nau('0.5') }], fee: '0.1', accept_lustration: true }, () => undefined);
    await mineUntil('the later claim', async () => {
      await ben.held();
      return (await ben.history()).filter((h) => h.kind === 'sent').every((h) => h.status === 'confirmed');
    });
    expect((await lookUpName(node, ben.core, 'ann', 'regtest'))?.address).toBe(mine);
    console.log('E2E name claimed, looked up, kept');

    // A vault with an heir: refused before its date, taken after it; and another taken back by its owner.
    const cyd = await wallet(m, node, 'cyd');
    const bens = { ...deps, core: cyd.core };
    const at = Date.now() + 150_000;
    const start = (await node.tipHeader()).height;
    const forHeir = await ann.core.vaultNew!(at, (NPT / 2n).toString(), start);
    const toKeep = await ann.core.vaultNew!(at + 86_400_000, NPT.toString(), start);
    const inside = (code: string, by = cyd) => findCheque(node, by.core, by.core.vault!(code), start);
    await pay(forHeir.vault, '0.5');
    await mineUntil('money in the first vault', async () => {
      await ann.held();
      return (await inside(forHeir.heir)).totalNau === NPT / 2n;
    });
    const cydsAddress = await cyd.core.address('generation', 0);
    if (Date.now() < at) {
      await expect(cashCheque(bens, cyd.core.vault!(forHeir.heir), await inside(forHeir.heir), cydsAddress, fee, () => undefined, true)).rejects.toThrow('has not come');
      console.log('E2E heir refused before the date');
    } else console.log('E2E the date passed too soon to try it early');
    await expect(cashCheque(bens, cyd.core.vault!(forHeir.vault), await inside(forHeir.vault), cydsAddress, fee, () => undefined, true)).rejects.toThrow('another wallet');
    await pay(toKeep.vault, '1');
    await mineUntil('money in the second vault', async () => {
      await ann.held();
      return (await inside(toKeep.vault, ann)).totalNau === NPT;
    });
    while (Date.now() < at + 1000) await pause(1000);
    // The wallet dates a transaction no later than the newest block, so one has to come after the date.
    cli('mine-blocks-to-wallet', '1');
    await pause(1000);
    await cashCheque(bens, cyd.core.vault!(forHeir.heir), await inside(forHeir.heir), cydsAddress, fee, () => undefined, true);
    await mineUntil('the heir paid', async () => (await cyd.held()) === NPT / 2n - fee);
    console.log('E2E heir paid after the date');
    const before = await ann.held();
    await cashCheque({ ...deps, core: ann.core }, ann.core.vault!(toKeep.vault), await inside(toKeep.vault, ann), await ann.core.address('generation', 0), fee, () => undefined, true);
    await mineUntil('the owner paid back', async () => (await ann.held()) === before + NPT - fee);
    console.log('E2E owner took the other back');

    // A vault two of three must open: made and paid by ann, asked for by cyd, agreed to by ben, built by cyd.
    const keys = [await ann.core.sharedKey!(), await ben.core.sharedKey!(), await cyd.core.sharedKey!()];
    const from = (await node.tipHeader()).height;
    const shared = await ann.core.sharedNew!(2, NPT.toString(), from, keys);
    await pay(shared, '1');
    const held = () => findCheque(node, cyd.core, cyd.core.vault!(shared), from);
    await mineUntil('money in the shared vault', async () => {
      await ann.held();
      return (await held()).totalNau === NPT;
    });
    const back = await cyd.core.address('viewing', 0);
    const asked = await cyd.core.sharedApprove!(await cyd.core.sharedSpend!(shared, back, fee.toString()), await cyd.core.sharedChoose!(await cyd.core.sharedSpend!(shared, back, fee.toString()), []));
    const cydHad = await cyd.held();
    await expect(cashCheque(bens, cyd.core.vault!(asked), await held(), back, fee, () => undefined, true)).rejects.toThrow('one more person');
    await expect(cyd.core.sharedApprove!(asked, 1)).rejects.toThrow('already approved');
    // The chain moves on while they agree: the approval stays good.
    cli('mine-blocks-to-wallet', '1');
    const agreed = await ben.core.sharedApprove!(asked, 0);
    expect(await ann.core.sharedShow!(agreed)).toMatchObject({ need: 2, of: 3, signed: [1, 2], mine: 0, to: back });
    await expect(cashCheque(bens, cyd.core.vault!(agreed), await held(), await cyd.core.address('viewing', 1), fee, () => undefined, true)).rejects.toThrow('not the payment');
    await cashCheque(bens, cyd.core.vault!(agreed), await held(), back, fee, () => undefined, true);
    await mineUntil('the shared vault emptied', async () => (await cyd.held()) === cydHad + NPT - fee);
    expect(await held()).toMatchObject({ totalNau: 0n, everPaid: true });
    console.log('E2E two of three opened a shared vault');

    const annsCoins = async () => ((await ann.core.storeRead!(ann.account.id, 'utxos')) as UtxoRecord[]).filter((u) => u.spentHeight === null);
    await pay(await ann.core.address('viewing', 0), '1');
    await mineUntil('a coin to join', async () => (await ann.held(), (await annsCoins()).length > 1 && (await annsCoins()).every((u) => !u.pendingTxid)));
    const join = nextJoin(await annsCoins(), nau01, Date.now())!;
    const before = (await annsCoins()).length;
    const joined = (join.sumNau - nau01).toString();
    await ann.send.send({ payments: [{ recipient: await ann.core.address('generation', 0), amount: joined, amount_nau: joined }], fee: '0.1', fee_nau: nau01.toString(), accept_lustration: true, coins: join.coins }, () => undefined);
    await mineUntil('the small coins joined', async () => (await ann.held(), (await annsCoins()).length === before - join.coins.length + 1));
    console.log('E2E joined', join.coins.length, 'of', before, 'coins');

    const checked = await ann.core.checkChain!(await node.tipBlockRaw(), 'regtest', Date.now());
    expect(checked).toMatchObject({ mock: true, height: (await node.tipHeader()).height });
    console.log('E2E newest block checked', JSON.stringify(checked));
  }, 3_000_000);
});
