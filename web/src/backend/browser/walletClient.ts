// Main-thread proxy for the wallet worker. Implements WalletCore by posting
// one request per call and resolving on the matching reply.

import type { CheckedChain, NameClaim, NewVault, SharedShown, GuestWallet, InputPlan, KeyKind, LedgerAnswer, LedgerOp, NextKeyIndices, RecoveryPart, ScanExpectation, ScanResult, SendPlan, SendRequest, StoredUtxo, TwinCandidate, WalletChange, WalletCore, WalletPart, WatchAccess, MempoolScan } from '../types';
import type { SeedEnvelope, SeedUnlock } from '../../storage/db';
import { WrongPasswordError } from '../../storage/envelope';
import type { WorkerRequest, WorkerResponse } from './walletWorker';

/** The wallet was locked while this call was waiting: its worker is gone. */
export class WalletLockedError extends Error {
  constructor() {
    super('wallet is locked');
    this.name = 'WalletLockedError';
  }
}

export class WalletWorkerClient implements WalletCore {
  private worker: Worker | null = null;
  private nextId = 1;
  private readonly pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();

  /** How long the worker may take to load the wasm core and answer a ping. */
  static readonly START_TIMEOUT_MS = 20_000;
  /** The same on a first visit, when the core may still have to be downloaded. */
  static readonly FIRST_START_TIMEOUT_MS = 90_000;
  private firstRun = false;

  /** Start the worker and load the core now, so that it is ready when it is first needed. */
  warmUp(firstRun = false): Promise<void> {
    this.firstRun = firstRun;
    return this.call<boolean>('ping').then(() => undefined);
  }

  private get w(): Worker {
    if (!this.worker) {
      const worker = new Worker(new URL('./walletWorker.ts', import.meta.url), { type: 'module' });
      worker.onmessage = ({ data }: MessageEvent<WorkerResponse>) => {
        const entry = this.pending.get(data.id);
        if (!entry) return;
        this.pending.delete(data.id);
        if (data.ok) entry.resolve(data.result);
        else entry.reject(data.errorName === 'WrongPasswordError' ? new WrongPasswordError() : new Error(data.error ?? 'wallet worker failed'));
      };
      worker.onerror = (e) => this.fail(new Error(e.message || 'wallet worker failed'));
      this.worker = worker;
      // A worker whose script the browser blocked never answers and never
      // errors, so every call would hang silently; a ping with a deadline
      // turns that into a visible failure.
      // Never advice to clear the site's data: that deletes every wallet here. Before the first wallet there is none to warn about.
      const timer = setTimeout(
        () =>
          this.fail(
            new Error(
              this.firstRun
                ? 'The wallet engine did not finish downloading. Check the connection, then try again.'
                : "The wallet engine did not start. Reload the page, and if that does not help, restart the browser. Do not clear this site's data to fix it: that deletes every wallet on this device, and only their seed phrases or backup files bring them back.",
            ),
          ),
        this.firstRun ? WalletWorkerClient.FIRST_START_TIMEOUT_MS : WalletWorkerClient.START_TIMEOUT_MS,
      );
      this.call<boolean>('ping').then(
        () => {
          clearTimeout(timer);
          // Downloaded once, the core is in the browser's cache: later starts are quick.
          this.firstRun = false;
        },
        () => clearTimeout(timer),
      );
    }
    return this.worker;
  }

  /** Reject everything in flight and drop the worker so the next call retries. */
  private fail(error: Error): void {
    for (const entry of this.pending.values()) entry.reject(error);
    this.pending.clear();
    this.worker?.terminate();
    this.worker = null;
  }

  private call<T>(op: string, args: unknown[] = [], transfer: Transferable[] = []): Promise<T> {
    const id = this.nextId++;
    const request: WorkerRequest = { id, op, args };
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      this.w.postMessage(request, transfer);
    });
  }

  /**
   * Lock: the worker goes, and with it the seed, the derived keys and the
   * wasm memory that held them. A message asking the worker to forget would
   * wait behind whatever it is busy with and would leave its memory in
   * place; ending it does neither. The next call starts a fresh worker,
   * which knows nothing until it is given an envelope and a password.
   */
  terminate(): void {
    this.worker?.terminate();
    this.worker = null;
    for (const entry of this.pending.values()) entry.reject(new WalletLockedError());
    this.pending.clear();
  }

  unlockEnvelope(envelope: SeedEnvelope, password: string, network: string, seedUnlock = false) {
    return this.call<SeedUnlock | null>('unlockEnvelope', [envelope, password, network, seedUnlock]);
  }
  unlockEnvelopeWithSecret(envelope: SeedEnvelope, wrapped: { iv: string; ciphertext: string }, secret: Uint8Array, network: string, seedUnlock = false) {
    return this.call<SeedUnlock | null>('unlockEnvelopeWithSecret', [envelope, wrapped, secret, network, seedUnlock]);
  }
  openEnvelope(envelope: SeedEnvelope, password: string, wantPhrase: boolean) {
    return this.call<string[] | null>('openEnvelope', [envelope, password, wantPhrase]);
  }
  envelopeTwin(envelope: SeedEnvelope, password: string, candidates: TwinCandidate[]) {
    return this.call<string | null>('envelopeTwin', [envelope, password, candidates]);
  }
  watchAccess(envelope: SeedEnvelope, password: string, network: string, kind: KeyKind, index: number) {
    return this.call<WatchAccess>('watchAccess', [envelope, password, network, kind, index]);
  }

  coreVersion() {
    return this.call<string>('coreVersion');
  }
  claimVersion(network: string, blockHeight: number) {
    return this.call<number>('claimVersion', [network, blockHeight]);
  }
  generatePhrase() {
    return this.call<string[]>('generatePhrase');
  }
  deriveKey(password: Uint8Array, salt: Uint8Array, mKib: number, tCost: number, pCost: number) {
    return this.call<Uint8Array>('deriveKey', [password, salt, mKib, tCost, pCost]);
  }
  parseAmount(text: string) {
    return this.call<string>('parseAmount', [text]);
  }
  formatAmount(nau: string) {
    return this.call<string>('formatAmount', [nau]);
  }
  isValidAddress(encoded: string, network: string) {
    return this.call<boolean>('isValidAddress', [encoded, network]);
  }
  phraseProblem(words: string[]) {
    return this.call<string | null>('phraseProblem', [words]);
  }
  splitPhrase(words: string[], need: number, of: number) {
    return this.call<RecoveryPart[]>('splitPhrase', [words, need, of]);
  }
  joinParts(parts: RecoveryPart[]) {
    return this.call<string[]>('joinParts', [parts]);
  }
  guest(phrase: string[], network: string): GuestWallet {
    return {
      address: () => this.call<string>('guestAddress', [phrase, network]),
      announcementFlags: (next) => this.call<string>('guestFlags', [phrase, network, next]),
      scanBlocks: (blocks, next, expectation) => this.call<ScanResult>('guestScan', [phrase, network, blocks, next, expectation]),
      buildSend: (inputs, snapshot, tipHeader, request, nowMs) => this.call<SendPlan>('guestBuildSend', [phrase, network, inputs, snapshot, tipHeader, request, nowMs]),
    };
  }
  checkChain(tipResponse: string, network: string, nowMs: number) {
    return this.call<CheckedChain>('checkChain', [tipResponse, network, nowMs]);
  }
  nameFlags(name: string) {
    return this.call<string>('nameFlags', [name]);
  }
  findName(blocksResponse: string, name: string, network: string, expectation: ScanExpectation) {
    return this.call<NameClaim | null>('findName', [blocksResponse, name, network, expectation]);
  }
  vaultNew(dateMs: number, amountNau: string, height: number) {
    return this.call<NewVault>('vaultNew', [dateMs, amountNau, height]);
  }
  sharedKey() {
    return this.call<string>('sharedKey', []);
  }
  sharedNew(need: number, amountNau: string, height: number, keys: string[]) {
    return this.call<string>('sharedNew', [need, amountNau, height, keys]);
  }
  sharedShow(text: string) {
    return this.call<SharedShown>('sharedShow', [text]);
  }
  sharedSpend(vault: string, to: string, feeNau: string) {
    return this.call<string>('sharedSpend', [vault, to, feeNau]);
  }
  sharedChoose(approval: string, used: number[]) {
    return this.call<number>('sharedChoose', [approval, used]);
  }
  sharedApprove(approval: string, one: number) {
    return this.call<string>('sharedApprove', [approval, one]);
  }
  vault(code: string): Omit<GuestWallet, 'address'> {
    return {
      announcementFlags: () => this.call<string>('vaultFlags', [code]),
      scanBlocks: (blocks, _next, expectation) => this.call<ScanResult>('vaultScan', [code, blocks, expectation]),
      buildSend: (inputs, snapshot, tipHeader, request, nowMs) => this.call<SendPlan>('vaultBuildSend', [code, inputs, snapshot, tipHeader, request, nowMs]),
    };
  }
  storeOpen(accountId: string) {
    return this.call<WalletPart[]>('storeOpen', [accountId]);
  }
  storeMigrate(accountId: string, parts: WalletPart[], dump: unknown) {
    return this.call<void>('storeMigrate', [accountId, parts, dump]);
  }
  ledger<O extends LedgerOp>(accountId: string, op: O) {
    return this.call<LedgerAnswer<O>>('storeLedger', [accountId, op]);
  }
  storeRebuild(accountId: string, dump: unknown) {
    return this.call<void>('storeRebuild', [accountId, dump]);
  }
  storeSetAside(accountId: string, dump: unknown) {
    return this.call<number>('storeSetAside', [accountId, dump]);
  }
  storeRead(accountId: string, part: WalletPart) {
    return this.call<unknown[]>('storeRead', [accountId, part]);
  }
  storeCommit(accountId: string, changes: WalletChange[]) {
    return this.call<void>('storeCommit', [accountId, changes]);
  }
  storeRemove(accountId: string) {
    return this.call<void>('storeRemove', [accountId]);
  }
  unlock(phrase: string[], network: string, contentKey?: Uint8Array) {
    if (contentKey) return this.call<void>('unlock', [phrase, network, contentKey], [contentKey.buffer as ArrayBuffer]);
    return this.call<void>('unlock', [phrase, network]);
  }
  lock() {
    return this.call<void>('lock');
  }
  isUnlocked() {
    return this.call<boolean>('isUnlocked');
  }
  address(kind: KeyKind, index: number) {
    return this.call<string>('address', [kind, index]);
  }
  announcementFlags(nextKeyIndices: NextKeyIndices) {
    return this.call<string>('announcementFlags', [nextKeyIndices]);
  }
  absoluteIndexSets(unspent: StoredUtxo[]) {
    return this.call<string>('absoluteIndexSets', [unspent]);
  }
  scanBlocks(blocksResponse: string, unspent: StoredUtxo[], nextKeyIndices: NextKeyIndices, expectation: ScanExpectation) {
    return this.call<ScanResult>('scanBlocks', [blocksResponse, unspent, nextKeyIndices, expectation]);
  }
  scanMempoolKernel(kernelResponse: string, unspent: StoredUtxo[], nextKeyIndices: NextKeyIndices, tipHeight: number) {
    return this.call<MempoolScan>('scanMempoolKernel', [kernelResponse, unspent, nextKeyIndices, tipHeight]);
  }
  planInputs(unspent: StoredUtxo[], request: SendRequest, nowMs: number) {
    return this.call<InputPlan>('planInputs', [unspent, request, nowMs]);
  }
  buildSend(inputs: StoredUtxo[], snapshotResponse: string, tipHeaderResponse: string, request: SendRequest, nowMs: number) {
    return this.call<SendPlan>('buildSend', [inputs, snapshotResponse, tipHeaderResponse, request, nowMs]);
  }
  mockProofCollection(witness: Uint8Array) {
    return this.call<Uint8Array>('mockProofCollection', [witness]);
  }
  assembleSubmission(kernel: Uint8Array, proofCollection: Uint8Array) {
    return this.call<unknown>('assembleSubmission', [kernel, proofCollection]);
  }
}
