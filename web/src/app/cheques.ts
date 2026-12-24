// NPT cheques: a small wallet made for one payment, whose seed phrase is the
// cheque. Whoever has the code can take the money, as with a banknote.
// Making one is an ordinary send to its address; cashing one is a send from
// it to the person's own wallet, which pays the fee; taking one back is
// cashing one's own. No server, and no rule of the chain's that is new.
//
// The code, for a QR or a message:
//   abyss-cheque:1:<network>:<height>:<18 words joined by ->
// `height` is the tip when it was made: nothing before it needs reading.
// It never goes in a web link, whose host would see it.

import type { GuestWallet, Prover, SendRequest, StoredUtxo, WalletCore } from '../backend/types';
import type { HistoryRecord, Network } from '../storage/db';
import type { NodeClient } from '../node/rpc';
import { NodeError } from '../node/rpc';
import type { EngineParts } from './engineParts';
import { cleanNote, MAX_SEND_ATTEMPTS, RequiresLustrationError, sendStamp, TIP_MOVED } from './send';

const CHEQUES = 'cheques';
const CODE = /^abyss-cheque:1:(main|testnet|regtest):(\d{1,9}):([a-z]+(?:-[a-z]+){17})$/;
const KEYS = { generation: 1, ec_hybrid: 0, viewing: 0 };
/** How many blocks are read, without a coin index, to find a cheque. */
const BLOCKS_AT_ONCE = 20;

export interface ChequeCode {
  network: Network;
  height: number;
  words: string[];
}

export function chequeText(code: ChequeCode): string {
  return ['abyss-cheque', 1, code.network, code.height, code.words.join('-')].join(':');
}

/** The cheque in a scanned or pasted text, or null. A message around the code is passed over. */
export function readCheque(text: string): ChequeCode | null {
  const found = /abyss-cheque:[a-z0-9:-]+/i.exec(text)?.[0] ?? text;
  const m = CODE.exec(found.trim().toLowerCase());
  return m ? { network: m[1] as Network, height: Number(m[2]), words: m[3].split('-') } : null;
}

/** A cheque this wallet made. */
export interface Cheque extends ChequeCode {
  id: string;
  address: string;
  /** As typed, in NPT. */
  amount: string;
  /** Who it is for, for the person only. */
  label: string;
  createdAt: number;
  /** Set once it was cashed or taken back, as last seen. */
  goneAt?: number;
}

/** Cheques from the private note or a backup file: only what reads as one. */
export function chequesFromFile(value: unknown): Cheque[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 500).flatMap((each: Partial<Cheque> | null) => {
    if (!each || typeof each !== 'object' || !Array.isArray(each.words) || !each.words.every((w) => typeof w === 'string')) return [];
    const code = readCheque(chequeText(each as ChequeCode));
    if (!code || typeof each.id !== 'string' || typeof each.address !== 'string' || typeof each.amount !== 'string' || typeof each.createdAt !== 'number') return [];
    return [{ ...code, id: each.id, address: each.address, amount: each.amount, label: typeof each.label === 'string' ? cleanNote(each.label) : '', createdAt: each.createdAt, ...(typeof each.goneAt === 'number' ? { goneAt: each.goneAt } : {}) }];
  });
}

export async function readCheques(core: WalletCore, engine: EngineParts, accountId: string): Promise<Cheque[]> {
  if (engine.where(accountId, 'private') !== 'engine') return [];
  const notes = (await core.storeRead!(accountId, 'private')) as { key: string; value: unknown }[];
  return chequesFromFile(notes.find((n) => n.key === CHEQUES)?.value);
}

/** Change the kept cheques, from what is kept now. Throws when they cannot be kept: a cheque that is not is money lost. */
export async function changeCheques(core: WalletCore, engine: EngineParts, accountId: string, change: (cheques: Cheque[]) => Cheque[]): Promise<Cheque[]> {
  if (engine.where(accountId, 'private') !== 'engine' || !core.storeCommit) throw new Error('Cheques cannot be kept for this wallet on this device.');
  const cheques = change(await readCheques(core, engine, accountId));
  await core.storeCommit(accountId, [cheques.length === 0 ? { op: 'deletePrivate', key: CHEQUES } : { op: 'putPrivate', key: CHEQUES, value: cheques }]);
  return cheques;
}

/**
 * Where a cheque stands, by the send that pays into it. 'unpaid': no such
 * send, or it failed. 'waiting': no block has it yet. 'open': there to be
 * cashed, as far as this wallet has seen.
 */
export type ChequeState = 'unpaid' | 'waiting' | 'open' | 'gone';
export function chequeState(cheque: Pick<Cheque, 'address' | 'goneAt'>, history: HistoryRecord[]): ChequeState {
  if (cheque.goneAt) return 'gone';
  const paid = history.filter((h) => h.kind === 'sent' && (h.recipient === cheque.address || h.payments?.some((p) => p.recipient === cheque.address)));
  if (paid.some((h) => h.status === 'confirmed')) return 'open';
  return paid.some((h) => h.status === 'pending') ? 'waiting' : 'unpaid';
}

export interface FoundCheque {
  /** Its coins that nobody has taken. */
  coins: StoredUtxo[];
  totalNau: bigint;
  /** Whether money was ever paid into it: with none left, it was cashed. */
  everPaid: boolean;
}

/** A cheque's small wallet, or a vault with an heir (vaults.ts), which has no address of its own. */
export type Guest = Omit<GuestWallet, 'address'>;
type FindNode = Pick<NodeClient, 'tipHeader' | 'hasCoinIndex' | 'blockHeightsByFlags' | 'getBlocksRaw' | 'batchAreBloomIndicesSet'>;

/** Look a cheque up on the chain. The node learns which coin the cheque is, not who asks for whom. */
export async function findCheque(node: FindNode, core: Pick<WalletCore, 'absoluteIndexSets'>, guest: Guest, height: number): Promise<FoundCheque> {
  const coins = new Map<string, StoredUtxo>();
  const read = async (from: number, to: number) => {
    const blocks = await node.getBlocksRaw(from, to);
    const scanned = await guest.scanBlocks(blocks, KEYS, { from, to, prev_hash: null, watch: [] });
    for (const block of scanned.blocks) for (const coin of block.incoming) coins.set(coin.hash, coin);
  };
  if (await node.hasCoinIndex()) {
    const heights = await node.blockHeightsByFlags(await guest.announcementFlags(KEYS));
    for (const h of [...new Set(heights)].sort((a, b) => a - b)) await read(h, h);
  } else {
    const tip = (await node.tipHeader()).height;
    for (let from = Math.max(1, height); from <= tip; from += BLOCKS_AT_ONCE) await read(from, Math.min(tip, from + BLOCKS_AT_ONCE - 1));
  }
  const all = [...coins.values()];
  if (all.length === 0) return { coins: [], totalNau: 0n, everPaid: false };
  const taken = await node.batchAreBloomIndicesSet(JSON.parse(await core.absoluteIndexSets(all)) as unknown[]);
  const left = all.filter((_, i) => !taken[i]);
  return { coins: left, totalNau: left.reduce((sum, c) => sum + BigInt(c.amount_nau), 0n), everPaid: true };
}

export type CashStage = 'building' | 'proving' | 'submitting';

export interface CashDeps {
  node: Pick<NodeClient, 'tipHeaderRaw' | 'restoreMembershipProofRaw' | 'submitTransaction'>;
  core: Pick<WalletCore, 'absoluteIndexSets' | 'claimVersion' | 'mockProofCollection' | 'assembleSubmission' | 'formatAmount'>;
  prover: Prover;
  /** The core's name of the network. */
  network: string;
  mock: boolean;
}

/** The cheque's money may be on its way: the node gave no clear answer. */
export class ChequeUnconfirmedError extends Error {
  constructor() {
    super('No clear answer came back from the node, so the cheque may have been cashed. Wait for the next block, then look at the cheque again.');
    this.name = 'ChequeUnconfirmedError';
  }
}

/**
 * Take everything on a cheque to `to`, less the fee. Built, proved and handed
 * over as a send is (app/send.ts); nothing is held or written down here,
 * since the coins are not this wallet's: the payment shows as one on its way
 * in, by the ordinary watch on the node's waiting transactions.
 * Throws RequiresLustrationError when the chain asks for the cheque's coin
 * to be made public and `acceptPublic` does not allow it.
 */
export async function cashCheque(deps: CashDeps, guest: Guest, found: FoundCheque, to: string, feeNau: bigint, onStage: (stage: CashStage) => void, acceptPublic = false): Promise<string> {
  const { node, core, prover } = deps;
  const amountNau = found.totalNau - feeNau;
  if (amountNau <= 0n) throw new Error('The cheque holds less than the network fee, so it cannot be cashed.');
  const request: SendRequest = {
    payments: [{ recipient: to, amount: await core.formatAmount(amountNau.toString()), amount_nau: amountNau.toString() }],
    fee: await core.formatAmount(feeNau.toString()),
    fee_nau: feeNau.toString(),
    accept_lustration: acceptPublic,
  };
  const sets = JSON.parse(await core.absoluteIndexSets(found.coins)) as unknown[];
  for (let attempt = 1; ; attempt++) {
    const last = attempt >= MAX_SEND_ATTEMPTS;
    onStage('building');
    const snapshot = await node.restoreMembershipProofRaw(sets);
    const tip = await node.tipHeaderRaw();
    const { stampMs, clockProblem } = sendStamp(Date.now(), tip.timestampMs);
    if (clockProblem) throw new Error(clockProblem);
    let built;
    try {
      built = await guest.buildSend(found.coins, snapshot, tip.raw, request, stampMs);
    } catch (e) {
      if (!last && e instanceof Error && e.message.includes(TIP_MOVED)) continue;
      if (e instanceof Error && e.message.includes('lustration')) throw new RequiresLustrationError();
      throw e;
    }
    const height = tip.height + 1;
    if (((await core.claimVersion?.(deps.network, height)) ?? 8) !== 8) throw new Error("This version of the app cannot send under the network's current rules. Update the app.");
    onStage('proving');
    const proof = deps.mock ? await core.mockProofCollection(built.witness) : (await prover.prove({ witness: built.witness, network: deps.network, blockHeight: height, threads: prover.defaultThreads() }, () => undefined)).proofCollection;
    onStage('submitting');
    const transaction = await core.assembleSubmission(built.kernel, proof);
    let accepted: boolean | null;
    try {
      accepted = await node.submitTransaction(transaction);
    } catch (e) {
      // Only the node's own answer says that it did not take it.
      if (!(e instanceof NodeError) || typeof e.code !== 'number') throw new ChequeUnconfirmedError();
      if (!last && /NotConfirmable/.test(e.message) && (await node.tipHeaderRaw()).height !== tip.height) continue;
      if (/NotConfirmable/.test(e.message)) throw new Error('The node refused it. The money has probably been taken already. Look again after the next block to be sure.');
      throw e;
    }
    if (accepted === null) throw new ChequeUnconfirmedError();
    if (!accepted) throw new Error('The node did not accept it. The cheque is untouched: try again in a moment.');
    return built.summary.txid;
  }
}
