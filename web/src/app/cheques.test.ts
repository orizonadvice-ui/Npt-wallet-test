import { describe, expect, it, vi } from 'vitest';

import type { GuestWallet, StoredUtxo } from '../backend/types';
import { NodeError } from '../node/rpc';
import type { HistoryRecord } from '../storage/db';
import { cashCheque, ChequeUnconfirmedError, chequesFromFile, chequeState, chequeText, findCheque, readCheque, type CashDeps, type Cheque } from './cheques';

const words = 'because curtain remove marble divide what early tilt debate evidence tag ramp acquire side tenant cloud nature index'.split(' ');
const code = { network: 'main' as const, height: 63000, words };
const cheque: Cheque = { ...code, id: 'c1', address: 'nolgam1cheque', amount: '5', label: 'Lea', createdAt: 1 };
const coin = (hash: string, nau: string) => ({ hash, amount_nau: nau }) as unknown as StoredUtxo;

describe('a cheque as text', () => {
  it('comes back as it was, also from inside a message', () => {
    expect(readCheque(chequeText(code))).toEqual(code);
    expect(readCheque(`Here you go!\n${chequeText(code)}\nLove`)).toEqual(code);
    for (const text of ['', words.join(' '), chequeText({ ...code, words: words.slice(1) }), 'neptunecash:nolgam1x']) expect(readCheque(text)).toBeNull();
  });

  it('is kept only when it reads as one', () => {
    expect(chequesFromFile([cheque, { ...cheque, words: ['a'] }, null, { ...cheque, id: 3 }, 'x'])).toEqual([cheque]);
    expect(chequesFromFile({})).toEqual([]);
  });
});

it('a cheque stands where the send that paid into it does', () => {
  const row = (status: string, more: object = {}) => ({ kind: 'sent', status, recipient: cheque.address, ...more }) as unknown as HistoryRecord;
  expect(chequeState(cheque, [])).toBe('unpaid');
  expect(chequeState(cheque, [row('failed')])).toBe('unpaid');
  expect(chequeState(cheque, [row('failed'), row('pending')])).toBe('waiting');
  expect(chequeState(cheque, [row('confirmed', { recipient: 'x', payments: [{ recipient: 'x', amountNau: '1' }, { recipient: cheque.address, amountNau: '5' }] })])).toBe('open');
  expect(chequeState({ ...cheque, goneAt: 2 }, [row('confirmed')])).toBe('gone');
});

describe('findCheque', () => {
  const guest = (at: Record<number, StoredUtxo[]>): GuestWallet =>
    ({
      announcementFlags: async () => '[]',
      scanBlocks: vi.fn(async (_blocks: string, _keys: unknown, { from, to }: { from: number; to: number }) => ({ blocks: Array.from({ length: to - from + 1 }, (_, i) => ({ incoming: at[from + i] ?? [] })) })),
    }) as unknown as GuestWallet;
  const node = (more: object) => ({ hasCoinIndex: async () => true, blockHeightsByFlags: async () => [70, 65, 70], getBlocksRaw: async () => '{}', tipHeader: async () => ({ height: 50 }), batchAreBloomIndicesSet: async (sets: unknown[]) => sets.map(() => false), ...more }) as never;
  const core = { absoluteIndexSets: async (coins: StoredUtxo[]) => JSON.stringify(coins.map((c) => c.hash)) };

  it('adds up its coins that nobody took', async () => {
    const found = await findCheque(node({ batchAreBloomIndicesSet: async (sets: string[]) => sets.map((s) => s === 'b') }), core, guest({ 65: [coin('a', '5')], 70: [coin('b', '7')] }), 60);
    expect(found).toMatchObject({ totalNau: 5n, everPaid: true });
    const gone = await findCheque(node({ batchAreBloomIndicesSet: async (sets: string[]) => sets.map(() => true) }), core, guest({ 65: [coin('a', '5')] }), 60);
    expect(gone).toEqual({ coins: [], totalNau: 0n, everPaid: true });
    expect(await findCheque(node({ blockHeightsByFlags: async () => [] }), core, guest({}), 60)).toEqual({ coins: [], totalNau: 0n, everPaid: false });
  });

  it('reads every block since it was made, on a node without a coin index', async () => {
    const wallet = guest({ 50: [coin('a', '5')] });
    expect((await findCheque(node({ hasCoinIndex: async () => false }), core, wallet, 10)).totalNau).toBe(5n);
    expect(vi.mocked(wallet.scanBlocks).mock.calls.map((c) => [c[2].from, c[2].to])).toEqual([[10, 29], [30, 49], [50, 50]]);
  });
});

describe('cashCheque', () => {
  const setup = (submit: () => Promise<boolean | null>, heights = [100]) => {
    let asked = 0;
    const deps = {
      node: { restoreMembershipProofRaw: async () => 'proofs', tipHeaderRaw: async () => ({ raw: 'tip', height: heights[Math.min(asked++, heights.length - 1)], timestampMs: null }), submitTransaction: vi.fn(submit) },
      core: { absoluteIndexSets: async () => '[]', claimVersion: async () => 8, mockProofCollection: async () => new Uint8Array(), assembleSubmission: async () => ({}), formatAmount: async (nau: string) => nau },
      prover: {},
      network: 'regtest',
      mock: true,
    } as unknown as CashDeps;
    const guest = { buildSend: vi.fn(async () => ({ witness: new Uint8Array(), kernel: new Uint8Array(), summary: { txid: 'tx' } })) };
    return { deps, guest, run: () => cashCheque(deps, guest as unknown as GuestWallet, { coins: [coin('a', '100')], totalNau: 100n, everPaid: true }, 'me', 30n, () => undefined) };
  };

  it('sends all of it but the fee', async () => {
    const { guest, run } = setup(async () => true);
    expect(await run()).toBe('tx');
    const request = (guest.buildSend.mock.calls as unknown[][])[0][3];
    expect(request).toMatchObject({ payments: [{ recipient: 'me', amount_nau: '70' }], fee_nau: '30' });
  });

  it('says so when it is not known whether the node took it', async () => {
    await expect(setup(async () => null).run()).rejects.toBeInstanceOf(ChequeUnconfirmedError);
    await expect(setup(async () => Promise.reject(new Error('timeout'))).run()).rejects.toBeInstanceOf(ChequeUnconfirmedError);
  });

  it('builds again when a block came meanwhile, and otherwise says it was cashed', async () => {
    let n = 0;
    const refusal = () => new NodeError('NotConfirmable', -32000, 'wallet_submitTransaction');
    const again = setup(async () => (n++ === 0 ? Promise.reject(refusal()) : true), [100, 101]);
    expect(await again.run()).toBe('tx');
    expect(again.guest.buildSend).toHaveBeenCalledTimes(2);
    await expect(setup(async () => Promise.reject(refusal())).run()).rejects.toThrow('probably been taken');
  });

  it('refuses one that cannot pay its fee', async () => {
    const { deps, guest } = setup(async () => true);
    await expect(cashCheque(deps, guest as unknown as GuestWallet, { coins: [coin('a', '30')], totalNau: 30n, everPaid: true }, 'me', 30n, () => undefined)).rejects.toThrow('less than the network fee');
  });
});
