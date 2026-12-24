// The wallet core as the app sees it: a small interface over the wasm
// package so the sync engine and the UI can be tested with a fake, and so
// the real one can live in a Web Worker.

import type { ContactRecord, HistoryRecord, SeedEnvelope, SeedUnlock } from '../storage/db';

export interface ScannedBlock {
  height: number;
  hash: string;
  prev_hash: string;
  timestamp_ms: number;
  incoming: StoredUtxo[];
  spent: string[];
  /** Which watched output commitments the block carries. */
  seen?: string[];
  /** The block's difficulty and the chain's work up to it, as the core counts them, kept to weigh a competing chain against. */
  difficulty?: number[] | null;
  cumulative_pow?: number[] | null;
}

/** A block as far as weighing chains needs (chain::Weighed in the core). */
export interface Weighed {
  height: number;
  hash: string;
  difficulty: number[];
  cumulativePow: number[];
}

/** Address kinds the app offers; names match the Rust serde names. */
export type KeyKind = 'generation' | 'ec_hybrid' | 'viewing';

/**
 * The kinds of key a coin can lie on: an address kind, or a symmetric key,
 * which has no address. Other wallets of the same seed phrase send their
 * change to one.
 */
export type CoinKeyKind = KeyKind | 'symmetric';

/** A wallet on this device, as envelopeTwin compares a seed phrase with it: by its seed phrase's wrapping. */
export interface TwinCandidate {
  id: string;
  seedUnlock: SeedUnlock;
}
export const KEY_KINDS: KeyKind[] = ['generation', 'ec_hybrid', 'viewing'];

/**
 * The two texts a watch-only wallet asks for about one address. Whoever
 * holds the viewing key (bech32m) reads every payment made to the address;
 * with the receiver preimage (hex) they also see when those coins are
 * spent. Neither spends. A View-only address is its own viewing key.
 */
export interface WatchAccess {
  viewingKey: string;
  receiverPreimage: string;
}

/** Next unused derivation index per key kind. */
export interface NextKeyIndices {
  generation: number;
  ec_hybrid: number;
  viewing: number;
  /** Absent until a symmetric key holds a coin. */
  symmetric?: number;
}

export interface ScanResult {
  blocks: ScannedBlock[];
  next_key_indices: NextKeyIndices;
}

/** An output of an unmined transaction that belongs to this wallet. */
export interface PendingIncoming {
  commitment: string;
  amount_nau: string;
  amount: string;
  key_kind: CoinKeyKind;
  key_index: number;
  /** Created by a transaction built from this seed: not incoming. */
  own: boolean;
  /** Time lock, if any, in milliseconds since the epoch. */
  release_date_ms?: number | null;
}

/**
 * What the node was asked for, so the core can hold the answer against it:
 * the heights, the block the first one must follow, and the output
 * commitments of pending sends to report back when a block carries them.
 */
export interface ScanExpectation {
  from: number;
  to: number;
  prev_hash: string | null;
  watch: string[];
}

/** How many addresses past the newest used one Receive offers; the core's KEY_LOOKAHEAD. The scan looks further. */
export const KEY_LOOKAHEAD = 5;

/** How many addresses past the newest used one a scan looks for payments on; the core's SCAN_LOOKAHEAD. */
export const SCAN_LOOKAHEAD = 20;

/** The same for a rescan asked to look further; the core's DEEP_SCAN_LOOKAHEAD. */
export const DEEP_SCAN_LOOKAHEAD = 100;

/** The core's message when a block does not follow the wallet's last one: a reorganisation, not an error. */
export const NOT_LINKED = 'chain check: not linked';

/** What one mempool transaction means for this wallet. */
export interface MempoolScan {
  incoming: PendingIncoming[];
  /** Hashes of this wallet's unspent UTXOs the transaction spends. */
  spent: string[];
  timestamp_ms: number;
}

/** Opaque to the app except for the fields it displays or indexes. */
export interface StoredUtxo {
  hash: string;
  /** Canonical commitment (explorer key); empty on records scanned before it was kept. */
  commitment?: string;
  /**
   * The height a transaction built from this seed was built against when it
   * created this coin (change, or a payment to itself); null when another
   * wallet created it; absent on records scanned before it was kept.
   */
  own_build_height?: number | null;
  amount_nau: string;
  amount: string;
  key_kind: CoinKeyKind;
  key_index: number;
  release_date_ms: number | null;
  confirmed_height: number;
  confirmed_block: string;
  confirmed_timestamp_ms: number;
  recovery: unknown;
}

/** One payment in a send: who is paid, and how much. */
export interface Payment {
  recipient: string;
  /** NPT as typed, for the record. */
  amount: string;
  /** The amount in nau, exactly as reviewed: what the core sends. */
  amount_nau: string;
}

export interface SendRequest {
  /** Who is paid, in the order of the outputs; at most `MAX_PAYMENTS`. */
  payments: Payment[];
  fee: string;
  accept_lustration: boolean;
  /** The fee in nau, exactly as reviewed. When present the core sends it and the text is for the record. */
  fee_nau?: string;
  /** The coins it spends, all of them (joinCoins.ts); the core does not read it. Absent: the core picks. */
  coins?: string[];
  /** The viewing-address key the change goes to, as the ledger's changeKey chose it. Absent: the first generation key. */
  change_viewing_index?: number;
}

export interface InputPlan {
  inputs: StoredUtxo[];
  absolute_index_sets: unknown[];
  total_in_nau: string;
}

export interface SendSummary {
  txid: string;
  input_hashes: string[];
  amount_nau: string;
  fee_nau: string;
  change_nau: string | null;
  /** Output commitments in kernel order: one per payment in the request's order, then the change if any. */
  output_commitments: string[];
  timestamp_ms: number;
  built_against_height: number;
  built_against_hash: string;
  requires_lustration: boolean;
}

export interface SendPlan {
  witness: Uint8Array;
  kernel: Uint8Array;
  summary: SendSummary;
}

/**
 * The parts of a wallet that can live in the engine's sealed log. The app
 * moves over one part at a time; `ENGINE_PARTS` says which have.
 */
export type WalletPart = 'details' | 'scan' | 'sync' | 'utxos' | 'blocks' | 'history' | 'contacts' | 'private';

/**
 * Parts written together, which therefore move together, in one batch: the
 * sync writes the scan state, its position, the coins, the blocks and the
 * history in a single step. The engine's migrate::CHAIN.
 */
export const CHAIN_PARTS: WalletPart[] = ['scan', 'sync', 'utxos', 'blocks', 'history'];

/** Where a pass begins: the last height scanned, and the hash the next block must follow. */
export interface Position {
  syncedHeight: number;
  syncedHash: string | null;
}

/** How a wallet is scanned, as the engine keeps it. */
export interface ScanSettings {
  birthdayHeight: number;
  nextKeyIndices: NextKeyIndices;
  /**
   * `fast` when a person asked for a restore through the node's coin index;
   * `rebuild` when the wallet's chain could not be moved into the engine and
   * is being rebuilt, which falls back to a plain scan on a node without one.
   */
  restore?: 'fast' | 'rebuild';
  restoredAt?: number;
  /** While a rescan asked to look further along the addresses runs: how far, and the block at which that ends. */
  lookAhead?: { keys: number; until?: number };
}

/**
 * One operation of the engine's ledger: every change to a wallet's coins,
 * history and scan position is one of these, decided against the wallet as
 * it is and applied only once written down. The names are the engine's
 * (ledger::op::Op).
 */
export type LedgerOp =
  | { op: 'unspentHashes' }
  | { op: 'spendable'; now: number }
  | { op: 'forkCandidates'; below: number }
  | { op: 'watchedCommitments' }
  | { op: 'announcementFlags' }
  | { op: 'absoluteIndexSets' }
  | { op: 'scanBlocks'; blocksResponse: string; from: number; to: number; prevHash: string | null }
  | { op: 'scanMempoolKernel'; kernelResponse: string }
  /** Weigh a stretch of a node's competing chain, from the kept block below `from` or from `after`. */
  | { op: 'checkBranch'; blocksResponse: string; from: number; to: number; after: Weighed | null }
  | { op: 'startPass'; tipHeight: number; startHint?: number | null }
  | { op: 'rollBack'; height: number; hash: string | null; now: number }
  | { op: 'persistScan'; result: ScanResult; keepBlocks?: number; now: number }
  | { op: 'finishFastRestore'; handover: number; lowest: number; now: number }
  | { op: 'resetForRescan'; height: number; fast: boolean; deep?: boolean }
  | { op: 'clearRestore' }
  | { op: 'changeKey' }
  | { op: 'recordPending'; entry: HistoryRecord }
  | { op: 'discardPending'; txid: string }
  | { op: 'forgetSend'; txid: string }
  /** Release the sends no block took in time, by the chain's time as this wallet checked it; `now` is this device's clock. Answers their ids. */
  | { op: 'expireSends'; now: number }
  /** The time of the newest block this wallet scanned, no more than an hour past `now`; null before one is kept. */
  | { op: 'chainTime'; now: number }
  | { op: 'recordOutgoing'; row: HistoryRecord }
  | { op: 'recordIncoming'; row: HistoryRecord }
  | { op: 'dropRow'; key: string }
  | { op: 'expireRow'; key: string }
  | { op: 'markMempoolChecked'; asked: string[]; present: string[]; at: number };

/** What each operation answers. */
export interface LedgerAnswers {
  unspentHashes: string[];
  spendable: StoredUtxo[];
  forkCandidates: [number, string][];
  watchedCommitments: string[];
  /** JSON text: the identifiers are 64-bit values a JavaScript number cannot hold. */
  announcementFlags: string;
  /** JSON text, for the same reason. */
  absoluteIndexSets: string;
  scanBlocks: ScanResult;
  scanMempoolKernel: MempoolScan;
  /** The last block shown, to go on from, and whether the chain shown holds more work than the blocks this wallet scanned. */
  checkBranch: { last: Weighed | null; heavier: boolean };
  startPass: Position;
  rollBack: null;
  persistScan: null;
  finishFastRestore: null;
  resetForRescan: null;
  clearRestore: null;
  /** The viewing-address key for the next send's change, or null: it then goes to the first generation key. */
  changeKey: number | null;
  recordPending: null;
  discardPending: null;
  /** Whether the send was given up: false when it was no longer pending. */
  forgetSend: boolean;
  expireSends: string[];
  chainTime: number | null;
  /** Whether the row was written; false when it was there already. */
  recordOutgoing: boolean;
  recordIncoming: boolean;
  dropRow: null;
  expireRow: null;
  markMempoolChecked: null;
}

export type LedgerAnswer<O extends LedgerOp> = LedgerAnswers[O['op']];

/** The parts the app reads from the engine today. The rest are still read from the app's own database. */
export const ENGINE_PARTS: WalletPart[] = ['contacts', 'scan', 'sync', 'utxos', 'blocks', 'history', 'private'];

/** One edit to a wallet's sealed log; the names are the engine's. */
export type WalletChange =
  | { op: 'putContact'; contact: ContactRecord }
  | { op: 'deleteContact'; id: string }
  | { op: 'putPrivate'; key: string; value: unknown }
  | { op: 'deletePrivate'; key: string };

/** One part of a seed phrase cut into several (recovery.rs). Without `set` and `check` when it was typed in by its words. */
export interface RecoveryPart {
  index: number;
  of: number;
  need: number;
  set?: string | null;
  check?: string | null;
  words: string[];
}

/** A second wallet beside the open one, by its seed phrase: a cheque's. Nothing of it is kept in the core. */
export interface GuestWallet {
  /** Its first Standard address. */
  address(): Promise<string>;
  announcementFlags(nextKeyIndices: NextKeyIndices): Promise<string>;
  scanBlocks(blocksResponse: string, nextKeyIndices: NextKeyIndices, expectation: ScanExpectation): Promise<ScanResult>;
  buildSend(inputs: StoredUtxo[], snapshotResponse: string, tipHeaderResponse: string, request: SendRequest, nowMs: number): Promise<SendPlan>;
}

/** What verifying the newest block's proof showed (chainproof.rs). */
export interface CheckedChain {
  height: number;
  hash: string;
  previous: string;
  /** The first height the proof covers. */
  from: number;
  builtOn: string;
  timestampMs: number;
  work: string;
  /** The network's own test proofs, which show nothing. */
  mock: boolean;
}

/** The first claim of a name on the chain (names.rs). */
export interface NameClaim {
  name: string;
  address: string;
  height: number;
}

/** The two codes of a new vault with an heir (heir.rs). */
export interface NewVault {
  vault: string;
  heir: string;
}

/** What a shared vault's code or an approval says (shared.rs). */
export interface SharedShown {
  vault: string;
  network: string;
  height: number;
  need: number;
  of: number;
  amountNau: string;
  /** Where an approval sends the money, and the fee; null for a vault's own code. */
  to: string | null;
  feeNau: string | null;
  /** Who signed, by their place among the members, from 0. */
  signed: number[];
  mine: number | null;
}

/** Everything the app asks of the wallet core, unlocked or not. */
export interface WalletCore {
  /** Version of the wasm wallet core package. */
  coreVersion?(): Promise<string>;
  /** Claim version the rules require at a height (5 before the fork, 8 after). */
  claimVersion?(network: string, blockHeight: number): Promise<number>;
  generatePhrase(): Promise<string[]>;
  deriveKey(password: Uint8Array, salt: Uint8Array, mKib: number, tCost: number, pCost: number): Promise<Uint8Array>;
  parseAmount(text: string): Promise<string>;
  formatAmount(nau: string): Promise<string>;
  isValidAddress(encoded: string, network: string): Promise<boolean>;
  /** Why `words` cannot be a seed phrase, in plain words, or null when they can. */
  phraseProblem(words: string[]): Promise<string | null>;
  /** Cut a phrase into `of` parts, any `need` of which give it back. */
  splitPhrase?(words: string[], need: number, of: number): Promise<RecoveryPart[]>;
  /** The phrase these parts give back; throws a sentence for the person when they do not. */
  joinParts?(parts: RecoveryPart[]): Promise<string[]>;
  guest?(phrase: string[], network: string): GuestWallet;
  /** Verify the newest block's proof, and with it the chain. `tipResponse` is the raw text of `chain_tip`. */
  checkChain?(tipResponse: string, network: string, nowMs: number): Promise<CheckedChain>;
  /** What the node's index is asked for to find the claims of a name, as JSON text. Throws a sentence for a name that cannot be one. */
  nameFlags?(name: string): Promise<string>;
  findName?(blocksResponse: string, name: string, network: string, expectation: ScanExpectation): Promise<NameClaim | null>;
  /** Make up a vault with an heir for the unlocked wallet. Nothing is paid yet. */
  vaultNew?(dateMs: number, amountNau: string, height: number): Promise<NewVault>;
  /** Shared vaults (shared.rs), for the unlocked wallet: a new key of its own to give the other members. */
  sharedKey?(): Promise<string>;
  /** The code of a new shared vault of these members' keys, of whom `need` must agree. */
  sharedNew?(need: number, amountNau: string, height: number, keys: string[]): Promise<string>;
  /** Reads a vault's code or an approval, and checks every signature in it. */
  sharedShow?(text: string): Promise<SharedShown>;
  /** An approval of paying a vault's money to `to`, that nobody has signed yet. */
  sharedSpend?(vault: string, to: string, feeNau: string): Promise<string>;
  /** Which of this wallet's one-time keys signs this approval, passing over the `used` ones. */
  sharedChoose?(approval: string, used: number[]): Promise<number>;
  /** The approval with this wallet's signature. `one` is its one-time key: write down that it is used before calling. */
  sharedApprove?(approval: string, one: number): Promise<string>;
  /** The coin of a vault: shared, by its code or an approval, or with an heir, by either of its codes; the owner's opens only with the owner's wallet unlocked. */
  vault?(code: string): Omit<GuestWallet, 'address'>;

  /**
   * Load the account into memory. Replaces any previously unlocked one.
   * `contentKey` is the key the wallet's sealed log is derived from: a new
   * wallet's envelope is sealed on the page, so the page has it once, and
   * hands it over with the phrase. It is zeroed on the way.
   */
  unlock(phrase: string[], network: string, contentKey?: Uint8Array): Promise<void>;
  /**
   * Open the envelope and load the account inside the core, so the phrase
   * never reaches the page. Throws WrongPasswordError. With `seedUnlock`,
   * also wraps the content key under the seed phrase and answers that
   * (AccountRecord.seedUnlock): only here are the two at hand together.
   * Optional: a core without it is given the phrase through `unlock`.
   */
  unlockEnvelope?(envelope: SeedEnvelope, password: string, network: string, seedUnlock?: boolean): Promise<SeedUnlock | null>;
  /** The same through a secret (a passkey's, or the seed phrase's), which is zeroed once used. */
  unlockEnvelopeWithSecret?(envelope: SeedEnvelope, wrapped: { iv: string; ciphertext: string }, secret: Uint8Array, network: string, seedUnlock?: boolean): Promise<SeedUnlock | null>;
  /** Check the password and, when `wantPhrase`, give the words back for showing. */
  openEnvelope?(envelope: SeedEnvelope, password: string, wantPhrase: boolean): Promise<string[] | null>;
  /**
   * Which of `candidates` holds the same seed phrase as `envelope`, by its
   * id, or null. The envelope is opened with `password` and nothing is
   * loaded, so a wallet already unlocked stays as it is. Throws
   * WrongPasswordError. Optional: without it, no candidate is found.
   */
  envelopeTwin?(envelope: SeedEnvelope, password: string, candidates: TwinCandidate[]): Promise<string | null>;
  /**
   * The viewing key and receiver preimage of one address. The envelope is
   * opened with `password` every time, as for showing the seed phrase, and
   * nothing is loaded: an unlocked wallet does not hand them out. Throws
   * WrongPasswordError. Optional: a core without it offers none.
   */
  watchAccess?(envelope: SeedEnvelope, password: string, network: string, kind: KeyKind, index: number): Promise<WatchAccess>;
  /**
   * Start the core now, so that it is ready when first needed. `firstRun`:
   * no wallet exists yet, and the core may still be downloading. Optional:
   * a core that is always ready has none.
   */
  warmUp?(firstRun?: boolean): Promise<void>;
  /** End the core's worker and everything in its memory. Optional: a core without it is asked to `lock`. */
  terminate?(): void;
  lock(): Promise<void>;
  isUnlocked(): Promise<boolean>;

  address(kind: KeyKind, index: number): Promise<string>;
  /** `blocksResponse` is the node's raw JSON-RPC response text for wallet_getBlocks. */
  scanBlocks(blocksResponse: string, unspent: StoredUtxo[], nextKeyIndices: NextKeyIndices, expectation: ScanExpectation): Promise<ScanResult>;
  /** The announcement flags of the keys a scan would try, as the JSON text of the index request. */
  announcementFlags(nextKeyIndices: NextKeyIndices): Promise<string>;
  /** The absolute index sets of these coins, as the JSON text of the index request. */
  absoluteIndexSets(unspent: StoredUtxo[]): Promise<string>;
  /** `kernelResponse` is the raw JSON-RPC response text of mempool_getTransactionKernel. */
  scanMempoolKernel(kernelResponse: string, unspent: StoredUtxo[], nextKeyIndices: NextKeyIndices, tipHeight: number): Promise<MempoolScan>;
  planInputs(unspent: StoredUtxo[], request: SendRequest, nowMs: number): Promise<InputPlan>;
  /** `snapshotResponse` and `tipHeaderResponse` are raw JSON-RPC response texts. */
  buildSend(
    inputs: StoredUtxo[],
    snapshotResponse: string,
    tipHeaderResponse: string,
    request: SendRequest,
    nowMs: number,
  ): Promise<SendPlan>;
  // The wallet's data in the engine. Optional while it arrives: a core
  // without these keeps every part in the app's own database, as before.

  /** Open the unlocked wallet's sealed log. Returns the parts that live in it. */
  storeOpen?(accountId: string): Promise<WalletPart[]>;
  /**
   * Move one part over from the app's database. `dump` is what that
   * database holds for this wallet. Checked record for record before a byte
   * is written; throws, having changed nothing, when it would not come
   * through unchanged.
   */
  storeMigrate?(accountId: string, parts: WalletPart[], dump: unknown): Promise<void>;
  /** The records of one part, in the app's own shape. */
  storeRead?(accountId: string, part: WalletPart): Promise<unknown[]>;
  /** Write a batch of changes: on disk by the time this resolves, whole or not at all. */
  storeCommit?(accountId: string, changes: WalletChange[]): Promise<void>;
  /**
   * When the chain would not move: start the engine's copy afresh from what
   * the wallet's record says, for the sync to rebuild from the chain. `dump`
   * is as for storeMigrate. The core deletes nothing from the app's
   * database; the app deletes its copy once the log holds the chain.
   */
  storeRebuild?(accountId: string, dump: unknown): Promise<void>;
  /**
   * When the wallet's log will not open: keep it whole under another name,
   * and carry on in a fresh log holding what could still be read of it (the
   * wallet's record, contacts, private notes, sends not yet settled), its
   * chain to be rebuilt by the sync. Answers how many entries could not be read.
   */
  storeSetAside?(accountId: string, dump: unknown): Promise<number>;
  /** Forget a wallet's log entirely. Needs no key: works on a locked wallet. */
  storeRemove?(accountId: string): Promise<void>;
  /** One ledger operation on the unlocked wallet's data. */
  ledger?<O extends LedgerOp>(accountId: string, op: O): Promise<LedgerAnswer<O>>;

  /** Mock ProofCollection for mock-proof networks (regtest), where real proofs are rejected. */
  mockProofCollection(witness: Uint8Array): Promise<Uint8Array>;
  assembleSubmission(kernel: Uint8Array, proofCollection: Uint8Array): Promise<unknown>;
}

// ---------------------------------------------------------------------------
// The prover. It takes a witness and returns a proof collection, and is the
// slowest thing the wallet does. It reports as each sub-proof starts and
// finishes; the first is most of the work, so the reports say which step a
// failure was in and what memory it took, not how far along the proof is.
// ---------------------------------------------------------------------------

export interface ProveRequest {
  witness: Uint8Array;
  network: string;
  blockHeight: number;
  threads: number;
}

export interface ProveProgress {
  index: number;
  total: number;
  name: string;
  /** Seconds spent on finished sub-proofs so far. */
  elapsedSeconds: number;
  memoryMb: number;
  threads: number;
}

export interface ProveOutcome {
  proofCollection: Uint8Array;
  seconds: number;
  memoryMb: number;
  threads: number;
}

/**
 * The prover as the send flow needs it. In a browser this is wasm in a
 * worker; in a native shell it is the same Rust compiled for the device.
 */
export interface Prover {
  prove(request: ProveRequest, onProgress: (p: ProveProgress) => void): Promise<ProveOutcome>;
  /** Abandon the running proof. Settles the promise `prove` returned. */
  cancel(): void;
  /** How many threads to ask for, as this implementation counts them. */
  defaultThreads(): number;
}

/**
 * Reads QR codes from camera frames and pictures: vault-qr (rxing, built from
 * this repository), as wasm in a worker in a browser and natively in a shell.
 */
export interface QrReader {
  /** What the scanner's readout calls it. */
  readonly name: string;
  /** How long the last read took, in milliseconds. */
  readonly lastMillis: number;
  /** The text of the QR code in `bitmap`, or null when there is none to read. The bitmap is closed. */
  read(bitmap: ImageBitmap): Promise<string | null>;
  /** Lets go of what the reader holds, such as its worker. */
  close(): void;
}
