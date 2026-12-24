// The send flow: plan inputs, fetch membership proofs, build
// the witness, prove in the prover worker, assemble, submit, and record the
// pending transaction with its inputs reserved. On any failure before
// submission nothing stays reserved.
//
// The coins and the pending row are the engine's to write. Holding a
// send's inputs, releasing them, and recording what became of it are each
// one operation, decided against the wallet as it is: a sync that marked a
// coin spent a moment earlier is not undone by a send that read it before.

import { NodeError, type NodeClient } from '../node/rpc';
import { cleanText } from '../util/text';
import type { LedgerAnswer, LedgerOp, Prover, ProveOutcome, ProveProgress } from '../backend/types';
import type { HistoryRecord, LastProving } from '../storage/db';
import type { InputPlan, SendPlan, SendRequest, StoredUtxo, WalletCore } from '../backend/types';
import { addressKey } from './addressLabels';

export type SendStage = 'planning' | 'membership-proofs' | 'building' | 'proving' | 'confirming' | 'offline' | 'submitting' | 'done';

/**
 * How long a proved send waits for the device to come back online before
 * it ends with nothing sent: the wallet's auto-lock waits for the send, and
 * an unattended device should not stay unlocked for long.
 */
export const OFFLINE_WAIT_MS = 10 * 60 * 1000;

/** Resolves once the browser says it is online; Stop, or the time limit, ends the wait with nothing sent. */
function onlineAgain(signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    if (navigator.onLine) return resolve();
    if (signal?.aborted) return reject(new SendCancelledError());
    const end = (settle: () => void) => {
      window.removeEventListener('online', back);
      signal?.removeEventListener('abort', stop);
      clearTimeout(timer);
      settle();
    };
    const back = () => end(resolve);
    const stop = () => end(() => reject(new SendCancelledError()));
    const timer = setTimeout(() => end(() => reject(new Error(`Nothing was sent: this device stayed offline for ${OFFLINE_WAIT_MS / 60_000} minutes. Send it again once you are back online.`))), OFFLINE_WAIT_MS);
    window.addEventListener('online', back);
    signal?.addEventListener('abort', stop, { once: true });
  });
}

export interface SendProgress {
  stage: SendStage;
  proving?: ProveProgress;
  /** With the first proving report: which prover the chain asked for. */
  claimVersion?: number;
  /** While proving: how many coins the send spends, which the proof's time grows with. */
  inputs?: number;
  /** Why the flow started over, when it did: shown on the strip. */
  note?: string;
  /** Once chosen: the key this send's change goes to, as kind:index. Receive offers no such address meanwhile. */
  changeKey?: string;
}

/**
 * How long a proof should take, in seconds, from the last one on this
 * device that went through, scaled up when this send spends more coins
 * than that one did; null without such a proof.
 */
export function proofEstimate(last: LastProving | undefined, inputs: number | undefined): number | null {
  if (!last || last.error || last.seconds <= 0) return null;
  return last.seconds * (inputs && last.inputs ? Math.max(1, inputs / last.inputs) : 1);
}

/** How many times a send is rebuilt and proved again after a block arrived during proving. */
export const MAX_SEND_ATTEMPTS = 3;

/** How the core says a block arrived between the proofs and the tip it read (`TIP_MOVED` in send.rs). */
export const TIP_MOVED = 'a new block arrived while the send was being built';

/** How long a note to self on a send may be: a short line. */
export const SEND_NOTE_MAX = 120;

/** A note to self as kept: no characters that change how text around it reads, and cut to length. */
export function cleanNote(text: string): string {
  return cleanText(text).slice(0, SEND_NOTE_MAX);
}

/** What a send is told besides what to pay. */
export interface SendOptions {
  /** The person's note to self, kept with the send in History on this device; never sent anywhere. */
  note?: string | null;
  /** The person's Cancel. */
  signal?: AbortSignal;
  /** The person's confirmation, asked while the proof runs; see `send`. */
  approved?: Promise<boolean>;
  /** Called once the pending row is written, just before the node hears of the send. */
  onRecorded?: (txid: string) => void | Promise<void>;
  /** Sends given up on that may still go through (givenUpRivals): this send spends a coin of each. */
  rivals?: HistoryRecord[];
}

/**
 * Sends given up on, or expired, that may still go through (mayStillGo) and
 * have a coin that is still free here. Giving up frees a send's coins but
 * cannot call it back, so every new send, whoever it pays, spends one coin
 * of each: two transactions that spend one coin cannot both confirm, and
 * once the new one does, the old one never can.
 */
export function givenUpRivals(history: HistoryRecord[], freeCoins: ReadonlySet<string>, spent: (coin: string) => boolean): HistoryRecord[] {
  return history.filter((h) => mayStillGo(h, spent) && h.inputHashes.some((coin) => freeCoins.has(coin)));
}

/** Why a send stops when a send given up on, named on its review, has no coin left to spend. */
export const RIVAL_GONE = 'Nothing was sent: an earlier send you gave up on has changed since the review, and may have just gone through. Check History before you send again.';

/** How long after a send confirmed the review still mentions it when the same is paid again. */
export const SAME_PAYMENT_WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * This device's sends that already paid one of `payees` the same amount:
 * still waiting for a block, however old, or confirmed less than a day ago.
 * A second payment like that is often the first one made again by mistake
 * (a request filled in again, a send that looked as if it had failed), so
 * the review says so. Sends given up on are left to `givenUpRivals`.
 */
export function sameSentRecently(history: HistoryRecord[], payees: { address: string; nau: bigint }[], nowMs = Date.now()): { address: string; record: HistoryRecord }[] {
  const found: { address: string; record: HistoryRecord }[] = [];
  for (const h of history) {
    if (h.kind !== 'sent' || h.givenUp || h.expired) continue;
    const recent = h.status === 'pending' || (h.status === 'confirmed' && nowMs - (h.stampMs ?? h.timestampMs) < SAME_PAYMENT_WINDOW_MS);
    if (!recent) continue;
    const paid = h.payments?.length ? h.payments : h.recipient ? [{ recipient: h.recipient, amountNau: h.amountNau }] : [];
    for (const p of payees) {
      const address = p.address.trim().toLowerCase();
      if (paid.some((x) => x.recipient.trim().toLowerCase() === address && BigInt(x.amountNau) === p.nau)) found.push({ address: p.address, record: h });
    }
  }
  return found;
}

/** The engine's note on a send the person gave up on; rows from before the mark was kept are told by it. */
const GAVE_UP = 'You gave up on this send.';

/** What happened to a send that expired, whatever words its row was stored with. */
export const EXPIRED_NOTE = 'No block took it within three days, so its coins are spendable again.';

/**
 * Whether a send that was not sent may still go through: one given up on,
 * or one that expired, none of whose coins has been spent. Its transaction
 * stays valid until then, so a block can still take it, and it shows up as
 * Sent if one does. `spent` says whether one of this wallet's coins has
 * been spent in a block.
 */
export function mayStillGo(h: HistoryRecord, spent: (coin: string) => boolean): boolean {
  return h.kind === 'sent' && h.status === 'failed' && (h.givenUp === true || h.expired === true || h.error === GAVE_UP) && !h.inputHashes.some(spent);
}

/**
 * Whether a send that was not sent may leave History: once it can no
 * longer go through (see mayStillGo). Until then its row is how the wallet
 * knows it, should it go through after all. Null for any other row.
 */
export function removable(h: HistoryRecord, spent: (coin: string) => boolean): boolean | null {
  if (h.kind !== 'sent' || h.status !== 'failed') return null;
  return !mayStillGo(h, spent);
}

/** The most recipients one send pays: the core refuses more (`MAX_PAYMENTS` in send.rs). */
export const MAX_PAYMENTS = 10;

/** What the recipients of a send get together, in nau. */
export function paymentsTotalNau(request: SendRequest): bigint {
  return request.payments.reduce((sum, p) => sum + BigInt(p.amount_nau), 0n);
}

/** The node's answer when a transaction no longer fits the chain: a stale snapshot, or an input already spent. */
function isNotConfirmable(e: unknown): boolean {
  return e instanceof Error && /NotConfirmable/.test(e.message);
}

export interface SendOutcome {
  txid: string;
  proving: ProveOutcome;
  claimVersion: number;
}

/** A send is already running; this one was not started and changed nothing. */
export class SendBusyError extends Error {
  constructor() {
    super('A send is already running.');
    this.name = 'SendBusyError';
  }
}

/**
 * The note kept about a wallet's last send that reached the node, in its
 * sealed log: what it paid and to whom, and whether the node answered.
 * Home shows it until it is dismissed or its row confirms, so a send that
 * ended while the app was locked, or closed, still says how it ended.
 */
export interface LastSend {
  at: number;
  accountId: string;
  txid: string;
  /** What the recipients get together, and the fee, in nau. */
  amountNau: string;
  feeNau: string;
  /** The first recipient; `others` counts the rest. */
  recipient: string;
  others: number;
  /** 'submitted': the node took it. 'unconfirmed': handed over, no answer. 'confirmed': a block took it, said once until dismissed. */
  state: 'submitted' | 'unconfirmed' | 'confirmed';
}

/**
 * The note written, in the wallet's sealed log, when a send starts, and
 * cleared when it ends, however it ends. Found at the next unlock, it is a
 * send the app was closed during: the wallet can then say how it ended.
 */
export interface SendStarted {
  at: number;
  accountId: string;
  amountNau: string;
  feeNau: string;
  recipient: string;
  others: number;
}

/** The person cancelled before anything was handed to the node. Nothing was sent and nothing is held. */
export class SendCancelledError extends Error {
  constructor() {
    super('Stopped. Nothing was sent.');
    this.name = 'SendCancelledError';
  }
}

/**
 * How long a send can wait for a block: a block may not carry a transaction
 * stamped more than three days before it, plus an hour for a reorganisation
 * (the engine's SEND_LIFETIME_MS, after which it releases the send's coins).
 */
export const SEND_LIFETIME_MS = (3 * 24 + 1) * 60 * 60 * 1000;

/** How long nodes keep a send waiting for a block before dropping it (neptune-core's mempool). */
export const MEMPOOL_KEEPS_MS = 10 * 60 * 60 * 1000;

/** What to do about a send that may have gone out, as its toast says it away from Home. */
export const MAY_HAVE_GONE = 'Do not send it again yet: the app checks with the node as it syncs, and Home says what it finds.';

/**
 * The transaction was handed to the node and no answer from the node came
 * back: none at all, or a server's error, or something that is not the
 * node's. It may have been sent. It stays in History as pending, with its
 * coins held, so that nobody pays twice on the strength of a lost answer.
 */
export class SendUnconfirmedError extends Error {
  constructor(
    public readonly txid: string,
    /** Why it is not known, when there is more to say than silence. */
    why?: string,
  ) {
    super(`${why ?? 'No answer came back from the node.'} ${MAY_HAVE_GONE}`);
    this.name = 'SendUnconfirmedError';
  }
}

/** How long after a hand-over a node may still be taking the send in: asked sooner, its "no" says nothing yet. */
export const NODE_SETTLES_MS = 60 * 1000;

/**
 * What is known of a pending send's hand-over to the node. 'taken': the
 * node said so, or has been seen holding it. Otherwise no answer came back
 * (`unanswered` holds when, by transaction id): 'absent' once the node,
 * asked clearly after that, did not have it, and 'unknown' until then.
 */
export type HandOver = 'taken' | 'unknown' | 'absent';
export function handOver(row: Pick<HistoryRecord, 'txid' | 'mempoolSeenAt' | 'mempoolCheckedAt'>, unanswered: Record<string, number>): HandOver {
  const endedAt = unanswered[row.txid];
  if (row.mempoolSeenAt || endedAt === undefined) return 'taken';
  return row.mempoolCheckedAt && row.mempoolCheckedAt >= endedAt + NODE_SETTLES_MS ? 'absent' : 'unknown';
}

/** The person did not approve the send (the password or passkey check was cancelled). Nothing was sent. */
export class SendNotApprovedError extends Error {
  constructor() {
    super('Not approved, so nothing was sent.');
    this.name = 'SendNotApprovedError';
  }
}

/**
 * The newest block's time and this device's clock, as far as a send is
 * concerned. A transaction is stamped with the time it is built at, and a
 * node refuses one stamped over a minute ahead of its own clock or more
 * than ten hours behind it (neptune-core's mempool): after minutes of
 * proving, and again on every retry. So the stamp is never later than the
 * newest block, which no node's clock is behind; and a device clock so far
 * behind that no stamp could pass is caught before proving starts.
 */
export function sendStamp(nowMs: number, tipTimestampMs: number | null): { stampMs: number; clockProblem: string | null } {
  if (tipTimestampMs === null || !Number.isFinite(tipTimestampMs) || tipTimestampMs <= 0) return { stampMs: nowMs, clockProblem: null };
  const behindMs = tipTimestampMs - nowMs;
  if (behindMs > 9 * 60 * 60 * 1000) {
    const hours = Math.round(behindMs / (60 * 60 * 1000));
    const how = hours >= 48 ? `${Math.round(hours / 24)} days` : `${hours} hours`;
    return {
      stampMs: nowMs,
      clockProblem: `Nothing was sent: this device's clock is ${how} behind the network, and nodes refuse a send stamped that far back. Set the date and time to automatic, then send again.`,
    };
  }
  return { stampMs: Math.min(nowMs, tipTimestampMs), clockProblem: null };
}

/** What a node's refusal of a send means, in words, for the refusals the app knows. */
function refusalText(e: Error): string | null {
  if (/FutureDated/.test(e.message)) return "Nothing was sent: the node says this send is dated in the future. This device's clock may be ahead; set the date and time to automatic, then send again.";
  if (/TooOld/.test(e.message)) return "Nothing was sent: the node says this send is dated too far in the past. Either this device's clock is behind, or the node is behind the network. Check the date and time, then try again, or choose another node in Settings, Advanced.";
  return null;
}

export class RequiresLustrationError extends Error {
  constructor() {
    super('this send requires lustration announcements; confirm to proceed');
    this.name = 'RequiresLustrationError';
  }
}

export class SendService {
  constructor(
    private readonly node: NodeClient,
    private readonly core: WalletCore,
    private readonly prover: Prover,
    private readonly accountId: string,
    private readonly network: string,
    private readonly threads: number,
    /** Regtest nodes accept only mock proofs; the prover is bypassed there. */
    private readonly useMockProofs = false,
  ) {}

  private ledger<O extends LedgerOp>(op: O): Promise<LedgerAnswer<O>> {
    if (!this.core.ledger) return Promise.reject(new Error('This build of the wallet core keeps no wallet data.'));
    return this.core.ledger(this.accountId, op);
  }

  /**
   * The newest block's time for a send's stamp: the node's word, but never
   * earlier than the newest block this wallet checked itself, so a node
   * cannot date a send in the past.
   */
  private async newestBlockTime(nodeSaysMs: number | null): Promise<number | null> {
    const checked = await this.ledger({ op: 'chainTime', now: Date.now() });
    if (checked === null) return nodeSaysMs;
    return nodeSaysMs === null ? checked : Math.max(nodeSaysMs, checked);
  }

  /** Unspent, unreserved, unlocked UTXOs available to spend. */
  spendable(nowMs = Date.now()): Promise<StoredUtxo[]> {
    return this.ledger({ op: 'spendable', now: nowMs });
  }

  /**
   * The inputs for `request`, with a coin of each send in `rivals` among
   * them (see givenUpRivals). The core picks largest first; a rival's coin
   * it did not pick is added, or, when that one coin pays for the send by
   * itself, taken alone, which leaves less to prove. A rival with no coin
   * left to spend may have gone through since the review: then nothing is
   * sent, as this send could no longer stop it.
   */
  private async planWith(spendable: StoredUtxo[], request: SendRequest, nowMs: number, rivals: HistoryRecord[]): Promise<InputPlan> {
    if (rivals.some((rival) => !spendable.some((u) => rival.inputHashes.includes(u.hash)))) throw new Error(RIVAL_GONE);
    const only = request.coins;
    if (only) {
      const inputs = spendable.filter((u) => only.includes(u.hash));
      if (inputs.length !== only.length) throw new Error('Nothing was sent: one of these coins was spent meanwhile. Start again.');
      return this.core.planInputs(inputs, request, nowMs);
    }
    const plan = await this.core.planInputs(spendable, request, nowMs);
    const largest = (coins: StoredUtxo[]) => coins.reduce<StoredUtxo | undefined>((big, u) => (!big || BigInt(u.amount_nau) > BigInt(big.amount_nau) ? u : big), undefined);
    const added: StoredUtxo[] = [];
    for (const rival of rivals) {
      const theirs = spendable.filter((u) => rival.inputHashes.includes(u.hash));
      const covered = theirs.some((u) => plan.inputs.some((i) => i.hash === u.hash) || added.includes(u));
      const coin = covered ? undefined : largest(theirs);
      if (coin) added.push(coin);
    }
    if (added.length === 0) return plan;
    if (added.length === 1) {
      try {
        return await this.core.planInputs(added, request, nowMs);
      } catch {
        // Not enough by itself: added to the plan below.
      }
    }
    const inputs = [...plan.inputs, ...added];
    return {
      inputs,
      absolute_index_sets: JSON.parse(await this.core.absoluteIndexSets(inputs)) as unknown[],
      total_in_nau: inputs.reduce((sum, u) => sum + BigInt(u.amount_nau), 0n).toString(),
    };
  }

  /**
   * `signal` is the person's Cancel. It is honoured up to the moment the
   * transaction is handed to the node, and checked right before that
   * moment; after it, the send goes through and says so, because a screen
   * that says "cancelled" over a payment that went out invites a second one.
   *
   * `approved`, when given, is the person's confirmation (a password or a
   * passkey), asked while the proof runs: nothing is handed to the node
   * until it resolves true, and false ends the send with nothing sent.
   */
  async send(request: SendRequest, onProgress: (p: SendProgress) => void, options: SendOptions = {}): Promise<SendOutcome> {
    const { note = null, signal, approved, onRecorded, rivals = [] } = options;
    const stopIfCancelled = () => {
      if (signal?.aborted) throw new SendCancelledError();
    };
    onProgress({ stage: 'planning' });
    // The stamp and the time-lock check both go by the newest block's time
    // when the device's clock is ahead of it (see sendStamp).
    const tip = await this.node.tipHeader();
    const first = sendStamp(Date.now(), await this.newestBlockTime(tip.timestamp));
    if (first.clockProblem) throw new Error(first.clockProblem);
    const plan = await this.planWith(await this.spendable(first.stampMs), request, first.stampMs, rivals);
    // Chosen once: a proof made again after a new block pays the same key.
    const changeIndex = await this.ledger({ op: 'changeKey' });
    const keyed: SendRequest = changeIndex === null ? request : { ...request, change_viewing_index: changeIndex };
    const changeKey = changeIndex === null ? undefined : addressKey('viewing', changeIndex);
    if (changeKey) onProgress({ stage: 'planning', changeKey });

    // The proof commits to the inputs as of one snapshot of the chain, and
    // blocks may be mined during the minutes of proving. Nodes from
    // neptune-core 0.18 on take a transaction built against any of the tip's
    // last three blocks and carry it forward; older nodes often take one a
    // block behind when that block left its coins alone. So a finished proof
    // is always offered to the node, and only when the node refuses it and
    // blocks have arrived meanwhile does the flow build on the new tip and
    // prove again, a few times at most.
    let again: string | undefined;
    for (let attempt = 1; ; attempt++) {
      stopIfCancelled();
      onProgress({ stage: 'membership-proofs', note: again });
      // Read the proofs before the header so a tip moving in between fails the
      // height check inside build_send rather than yielding mismatched data.
      const snapshotResponse = await this.node.restoreMembershipProofRaw(plan.absolute_index_sets);
      const tipHeader = await this.node.tipHeaderRaw();

      onProgress({ stage: 'building', note: again });
      let built;
      const stamp = sendStamp(Date.now(), await this.newestBlockTime(tipHeader.timestampMs)).stampMs;
      try {
        built = await this.core.buildSend(plan.inputs, snapshotResponse, tipHeader.raw, keyed, stamp);
      } catch (e) {
        if (e instanceof Error && e.message.includes('lustration')) throw new RequiresLustrationError();
        // A block between the two questions above: nothing is proved yet, so
        // ask again, as a block during proving would. Nothing to tell.
        if (e instanceof Error && e.message.includes(TIP_MOVED)) {
          if (attempt >= MAX_SEND_ATTEMPTS) throw new Error('Nothing was sent: new blocks kept arriving while the send was being built. Try again in a moment.');
          continue;
        }
        // Locking by hand during a proof is fine as long as the proof can be
        // used. A block that arrives meanwhile means building again, and
        // building needs the keys, which a locked wallet does not have.
        if (attempt > 1 && e instanceof Error && /wallet is locked/i.test(e.message)) {
          throw new Error('Nothing was sent. A new block arrived during the proof, and the wallet locked before the send could be rebuilt. Unlock and send again.');
        }
        throw e;
      }

      // A proof is made for the rules of the block that can confirm the
      // transaction: not the tip, which already exists, but the next one.
      // Every network is past the delta fork, whose proofs carry claim
      // version 8; any other version means rules this app does not know.
      const confirmationHeight = tipHeader.height + 1;
      const version = (await this.core.claimVersion?.(this.network, confirmationHeight)) ?? 8;
      onProgress({ stage: 'proving', claimVersion: version, note: again, inputs: plan.inputs.length });
      if (version !== 8) throw new Error(`This version of the app cannot send under the network's current rules. Update the app.`);
      stopIfCancelled();
      let proving: ProveOutcome;
      try {
        proving = this.useMockProofs
          ? { proofCollection: await this.core.mockProofCollection(built.witness), seconds: 0, memoryMb: 0, threads: 0 }
          : await this.prover.prove(
              { witness: built.witness, network: this.network, blockHeight: confirmationHeight, threads: this.threads },
              (p) => onProgress({ stage: 'proving', proving: p, note: again, inputs: plan.inputs.length }),
            );
      } catch (e) {
        if (signal?.aborted) throw new SendCancelledError();
        throw e;
      }
      // The person's confirmation, asked while the proof ran, is awaited
      // before anything reaches the node: said as what it is, not as a send
      // already on its way.
      if (approved) {
        onProgress({ stage: 'confirming', note: again });
        if (!(await approved)) throw new SendNotApprovedError();
      }
      // The proof is made; what follows is quick and is not a time to offer
      // Cancel as if minutes of work were still ahead.
      onProgress({ stage: 'submitting', note: again });

      const moved = async () => (await this.node.tipHeaderRaw()).height !== tipHeader.height;
      const transaction = await this.core.assembleSubmission(built.kernel, proving.proofCollection);
      // A device that says it is offline cannot reach the node: handed
      // over now, the send would end as one that may have gone out, its
      // coins held for days. It keeps its proof and waits for the
      // connection instead; a node that then finds the proof too old is
      // the refusal below, which proves again.
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        onProgress({ stage: 'offline', note: again });
        await onlineAgain(signal);
        onProgress({ stage: 'submitting', note: again });
      }
      // The last moment Cancel means anything.
      stopIfCancelled();
      // The send is written down, and its coins held, before the node hears
      // of it. If the answer is lost on the way back (a phone changing
      // networks, a tab killed), the wallet still knows a payment may be out
      // there, and a second attempt cannot quietly pick the same coins or,
      // after the first confirms, different ones.
      const txid = built.summary.txid;
      await this.recordPending(txid, request, built.summary, note, changeKey);
      await onRecorded?.(txid);
      let accepted: boolean | null;
      try {
        accepted = await this.node.submitTransaction(transaction);
      } catch (e) {
        // Only the node's own answer says what it did. No answer, a server's
        // error (a gateway in front of a slow node answers 504 whether or not
        // the node took it), or something that is not the node's: it may
        // have been taken, and everything stays held.
        if (!(e instanceof NodeError) || typeof e.code !== 'number') {
          const why =
            e instanceof NodeError && e.code === 'http'
              ? `The node's server answered with an error (HTTP ${e.status}), so it is not known whether this send went out.`
              : e instanceof NodeError && e.code === 'garbled'
                ? "The node's answer could not be read, so it is not known whether this send went out."
                : undefined;
          throw new SendUnconfirmedError(txid, why);
        }
        // The node answered, and the answer was no: nothing is out there.
        await this.discardPending(txid);
        const known = refusalText(e);
        if (known) throw new Error(known);
        if (!isNotConfirmable(e)) throw e;
        // Refused as unconfirmable. With blocks mined since the snapshot, the
        // proof was built too far behind the tip, or a new block touched its
        // coins: build on the new tip and prove again. With none, a coin it
        // spends is gone.
        if (await moved()) {
          if (attempt >= MAX_SEND_ATTEMPTS) throw new Error(`Nothing was sent: new blocks kept arriving during the proof. Try again in a moment.`);
          again = `A new block arrived, so the proof is being made again (attempt ${attempt + 1} of ${MAX_SEND_ATTEMPTS}). Nothing has been sent yet.`;
          continue;
        }
        throw new Error('Nothing was sent: the node says one of the coins is already spent. Wait for the next block, then try again; if it keeps happening, rescan in Settings, Advanced to refresh your coins.');
      }
      if (accepted === null) throw new SendUnconfirmedError(txid, "The node's answer did not say whether it took this send.");
      if (!accepted) {
        await this.discardPending(txid);
        throw new Error('Nothing was sent: the node did not accept it.');
      }

      onProgress({ stage: 'done' });
      return { txid: built.summary.txid, proving, claimVersion: version };
    }
  }

  /** Mark the inputs reserved and add the pending history entry. */
  private async recordPending(txid: string, request: SendRequest, summary: SendPlan['summary'], note: string | null, changeKey?: string): Promise<void> {
    const commitments = summary.output_commitments ?? [];
    const entry: HistoryRecord = {
      key: `${this.accountId}:sent:${txid}`,
      accountId: this.accountId,
      kind: 'sent',
      status: 'pending',
      txid,
      amountNau: summary.amount_nau,
      feeNau: summary.fee_nau,
      timestampMs: Date.now(),
      height: null,
      inputHashes: summary.input_hashes,
      recipient: request.payments[0]?.recipient ?? null,
      payments: request.payments.map((p) => ({ recipient: p.recipient, amountNau: p.amount_nau })),
      error: null,
      changeNau: summary.change_nau,
      // Kernel order: one output per payment, in the request's order, then the change.
      outputs: commitments.map((commitment, i) => ({ commitment, role: i < request.payments.length ? 'recipient' : 'change' })),
      note,
      // The transaction's own timestamp: three days of the chain's time
      // after it, no block can take the send (see the engine's expire_sends).
      stampMs: summary.timestamp_ms,
      // Until the send is settled, no other send's change goes to this key, and Receive does not offer it.
      ...(changeKey && summary.change_nau ? { changeKey } : {}),
    };
    // The inputs held and the row written, together.
    await this.ledger({ op: 'recordPending', entry });
  }

  /** The node refused it: release the inputs and drop the row, as if it had never been written. */
  private async discardPending(txid: string): Promise<void> {
    await this.ledger({ op: 'discardPending', txid });
  }

  /**
   * Give up on a pending send: release its inputs and mark it failed.
   * False when it was no longer pending, a block having confirmed it
   * meanwhile: nothing was given up.
   */
  forget(txid: string): Promise<boolean> {
    return this.ledger({ op: 'forgetSend', txid });
  }

  /**
   * Take a send that was not sent out of History, once it can no longer go
   * through (see removable): judged by its row and coins as they are now,
   * not by the copy the screen holds.
   */
  async remove(record: HistoryRecord): Promise<void> {
    const rows = (await this.core.storeRead?.(this.accountId, 'history')) as HistoryRecord[] | undefined;
    const live = rows ? rows.find((h) => h.key === record.key) : record;
    if (!live) return;
    const coins = (await this.core.storeRead?.(this.accountId, 'utxos')) as { hash: string; spentHeight: number | null }[] | undefined;
    const spent = new Set((coins ?? []).filter((u) => u.spentHeight !== null).map((u) => u.hash));
    if (removable(live, (coin) => spent.has(coin)) !== true) throw new Error('This send may still go through, so it stays in History for now.');
    await this.ledger({ op: 'dropRow', key: record.key });
  }
}
