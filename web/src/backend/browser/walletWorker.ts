// Wallet worker: hosts the wasm wallet core so key derivation, scanning and
// witness building never block the UI thread, and so the decrypted seed
// lives in this worker's memory only. Terminating the worker locks.
//
// Unlocking happens in here too: the page hands over the stored envelope
// and the password, and this worker derives the key, decrypts the phrase
// and loads the account. The phrase is never on the page's own heap at an
// unlock. It reaches the page only when it has to be seen: once when a new
// wallet's words are written down, and when the person asks to see them.

import { openSeed, openSeedKeepingKey, openSeedWithSecretKeepingKey, sealSeedUnlock, seedUnlockMatches, WrongPasswordError, type DeriveKey } from '../../storage/envelope';
import type { SeedEnvelope, SeedUnlock } from '../../storage/db';
import { LogStore } from '../../storage/logStore';
import type { LedgerOp, TwinCandidate, WalletPart } from '../types';
import { EngineHost } from './engineHost';

// Served untransformed from the public dir, like the prover package.
type CoreModule = typeof import('../../../public/wasm/core/vault_core');
type Account = InstanceType<CoreModule['Account']>;


export interface WorkerRequest {
  id: number;
  op: string;
  args: unknown[];
}

export interface WorkerResponse {
  id: number;
  ok: boolean;
  result?: unknown;
  error?: string;
  /** The error's class name, so the page can tell a wrong password from a failure. */
  errorName?: string;
  transfer?: Transferable[];
}

let ready: Promise<CoreModule> | null = null;
let account: Account | null = null;

// The unlocked wallet's data: its sealed log, and the content key the
// log's key is derived from, inside the wasm core. Neither goes back to the
// page. Locking ends this worker, and all of it with it.
let logStore: Promise<LogStore> | null = null;
let host: EngineHost | null = null;

function engine(m: CoreModule): EngineHost {
  host ??= new EngineHost(m, () => (logStore ??= LogStore.open()), () => account);
  return host;
}

function ensureReady(): Promise<CoreModule> {
  const p =
    ready ??
    (async () => {
      const url = new URL('/wasm/core/vault_core.js', self.location.origin).href;
      const m = (await import(/* @vite-ignore */ url)) as CoreModule;
      await m.default();

      return m;
    })();
  ready = p;
  return p;
}

/** The seed phrase's wrapping of the content key, made while both are here. An unlock never fails for want of it. */
async function spareSeedUnlock(phrase: string[], contentKey: Uint8Array): Promise<SeedUnlock | null> {
  try {
    return await sealSeedUnlock(phrase, contentKey);
  } catch (e) {
    console.warn(`The seed phrase's wrapping was not made: ${e instanceof Error ? e.message : String(e)}`);
    return null;
  }
}

function requireAccount(): Account {
  if (!account) throw new Error('wallet is locked');
  return account;
}

async function handle(op: string, args: unknown[]): Promise<{ result: unknown; transfer?: Transferable[] }> {
  const m = await ensureReady();
  switch (op) {
    case 'ping':
      return { result: true };
    case 'coreVersion':
      return { result: m.core_version() };
    case 'claimVersion':
      return { result: m.claim_version(args[0] as string, BigInt(args[1] as number)) };
    case 'generatePhrase':
      return { result: m.generate_phrase() };
    case 'deriveKey': {
      const [password, salt, mKib, tCost, pCost] = args as [Uint8Array, Uint8Array, number, number, number];
      const key = m.derive_key(password, salt, mKib, tCost, pCost);
      return { result: key, transfer: [key.buffer] };
    }
    case 'parseAmount':
      return { result: m.parse_amount(args[0] as string) };
    case 'formatAmount':
      return { result: m.format_amount(args[0] as string) };
    case 'isValidAddress':
      return { result: m.is_valid_address(args[0] as string, args[1] as string) };
    case 'phraseProblem':
      return { result: m.phrase_problem(args[0] as string[]) ?? null };
    case 'splitPhrase':
      return { result: JSON.parse(m.split_phrase(args[0] as string[], args[1] as number, args[2] as number)) };
    case 'joinParts':
      return { result: m.join_parts(JSON.stringify(args[0])) };
    case 'checkChain':
      return { result: JSON.parse(m.check_chain(args[0] as string, args[1] as string, args[2] as number)) };
    case 'nameFlags':
      return { result: m.name_flags(args[0] as string) };
    case 'findName':
      return { result: JSON.parse(m.find_name(args[0] as string, args[1] as string, args[2] as string, JSON.stringify(args[3]))) };
    case 'vaultNew':
      return { result: JSON.parse(requireAccount().vault_new(args[0] as number, args[1] as string, args[2] as number)) };
    case 'sharedKey':
      return { result: requireAccount().shared_key() };
    case 'sharedNew':
      return { result: requireAccount().shared_new(args[0] as number, args[1] as string, args[2] as number, args[3] as string[]) };
    case 'sharedShow':
      return { result: JSON.parse(requireAccount().shared_show(args[0] as string)) };
    case 'sharedSpend':
      return { result: requireAccount().shared_spend(args[0] as string, args[1] as string, args[2] as string) };
    case 'sharedChoose':
      return { result: requireAccount().shared_choose(args[0] as string, new Uint32Array(args[1] as number[])) };
    case 'sharedApprove':
      return { result: requireAccount().shared_approve(args[0] as string, args[1] as number) };
    case 'vaultFlags':
      return { result: m.vault_flags(args[0] as string) };
    case 'vaultScan':
      return { result: JSON.parse(m.vault_scan(args[0] as string, args[1] as string, JSON.stringify(args[2]))) };
    case 'vaultBuildSend': {
      const [code, inputs, snapshotResponse, tipHeaderResponse, request, nowMs] = args as [string, unknown[], string, string, unknown, number];
      const plan = requireAccount().vault_build_send(code, JSON.stringify(inputs), snapshotResponse, tipHeaderResponse, JSON.stringify(request), nowMs);
      const witness = plan.witness();
      const kernel = plan.kernel();
      const summary = JSON.parse(plan.summary());
      plan.free();
      return { result: { witness, kernel, summary }, transfer: [witness.buffer, kernel.buffer] };
    }
    // A cheque's own small wallet, opened for one question; the open wallet is not touched.
    case 'guestAddress':
    case 'guestFlags':
    case 'guestScan':
    case 'guestBuildSend': {
      const [phrase, network, ...rest] = args as [string[], string, ...unknown[]];
      const guest = new m.Account(phrase, network);
      try {
        if (op === 'guestAddress') return { result: guest.address('generation', 0n) };
        if (op === 'guestFlags') return { result: guest.announcement_flags(JSON.stringify(rest[0])) };
        if (op === 'guestScan') return { result: JSON.parse(guest.scan_blocks(rest[0] as string, '[]', JSON.stringify(rest[1]), JSON.stringify(rest[2]))) };
        const plan = guest.build_send(JSON.stringify(rest[0]), rest[1] as string, rest[2] as string, JSON.stringify(rest[3]), rest[4] as number);
        const witness = plan.witness();
        const kernel = plan.kernel();
        const summary = JSON.parse(plan.summary());
        plan.free();
        return { result: { witness, kernel, summary }, transfer: [witness.buffer, kernel.buffer] };
      } finally {
        guest.free();
      }
    }
    case 'unlock': {
      account?.free();
      account = new m.Account(args[0] as string[], args[1] as string);
      engine(m).keep((args[2] as Uint8Array | undefined) ?? null);
      return { result: null };
    }
    case 'unlockEnvelope': {
      const [envelope, password, network, seedUnlock] = args as [SeedEnvelope, string, string, boolean | undefined];
      const derive: DeriveKey = (pw, salt, mKib, tCost, pCost) => m.derive_key(pw, salt, mKib, tCost, pCost);
      const opened = await openSeedKeepingKey(envelope, password, derive);
      const made = seedUnlock ? await spareSeedUnlock(opened.phrase, opened.contentKey) : null;
      account?.free();
      account = new m.Account(opened.phrase, network);
      engine(m).keep(opened.contentKey);
      return { result: made };
    }
    case 'unlockEnvelopeWithSecret': {
      const [envelope, wrapped, secret, network, seedUnlock] = args as [SeedEnvelope, { iv: string; ciphertext: string }, Uint8Array, string, boolean | undefined];
      try {
        const opened = await openSeedWithSecretKeepingKey(envelope, wrapped, secret);
        const made = seedUnlock ? await spareSeedUnlock(opened.phrase, opened.contentKey) : null;
        account?.free();
        account = new m.Account(opened.phrase, network);
        engine(m).keep(opened.contentKey);
        return { result: made };
      } finally {
        secret.fill(0);
      }
    }
    case 'envelopeTwin': {
      const [envelope, password, candidates] = args as [SeedEnvelope, string, TwinCandidate[]];
      const derive: DeriveKey = (pw, salt, mKib, tCost, pCost) => m.derive_key(pw, salt, mKib, tCost, pCost);
      const phrase = await openSeed(envelope, password, derive);
      for (const candidate of candidates) {
        if (await seedUnlockMatches(candidate.seedUnlock, phrase)) return { result: candidate.id };
      }
      return { result: null };
    }
    case 'watchAccess': {
      // From the envelope and the password, in an account made for the asking: the unlocked one is never asked.
      const [envelope, password, network, kind, index] = args as [SeedEnvelope, string, string, string, number];
      const derive: DeriveKey = (pw, salt, mKib, tCost, pCost) => m.derive_key(pw, salt, mKib, tCost, pCost);
      const opened = new m.Account(await openSeed(envelope, password, derive), network);
      try {
        return { result: JSON.parse(opened.watch_access(kind, BigInt(index))) };
      } finally {
        opened.free();
      }
    }
    case 'storeOpen':
      return { result: await engine(m).open(args[0] as string) };
    case 'storeMigrate': {
      const [accountId, parts, dump] = args as [string, WalletPart[], unknown];
      return { result: await engine(m).migrate(accountId, parts, dump) };
    }
    case 'storeRebuild': {
      const [accountId, dump] = args as [string, unknown];
      return { result: await engine(m).rebuild(accountId, dump) };
    }
    case 'storeSetAside': {
      const [accountId, dump] = args as [string, unknown];
      return { result: await engine(m).setAside(accountId, dump) };
    }
    case 'storeRead': {
      const [accountId, part] = args as [string, WalletPart];
      return { result: await engine(m).read(accountId, part) };
    }
    case 'storeCommit': {
      const [accountId, changes] = args as [string, unknown[]];
      return { result: await engine(m).commit(accountId, changes) };
    }
    case 'storeLedger': {
      const [accountId, op] = args as [string, LedgerOp];
      return { result: await engine(m).ledger(accountId, op) };
    }
    case 'storeRemove':
      return { result: await engine(m).remove(args[0] as string) };
    case 'openEnvelope': {
      // For showing the words, and for proving a password: the one place the phrase goes back to the page.
      const [envelope, password, wantPhrase] = args as [SeedEnvelope, string, boolean];
      const derive: DeriveKey = (pw, salt, mKib, tCost, pCost) => m.derive_key(pw, salt, mKib, tCost, pCost);
      const phrase = await openSeed(envelope, password, derive);
      return { result: wantPhrase ? phrase : null };
    }
    case 'lock':
      account?.free();
      account = null;
      engine(m).keep(null);
      return { result: null };
    case 'isUnlocked':
      return { result: account !== null };
    case 'address':
      return { result: requireAccount().address(args[0] as string, BigInt(args[1] as number)) };
    case 'announcementFlags':
      return { result: requireAccount().announcement_flags(JSON.stringify(args[0])) };
    case 'absoluteIndexSets':
      return { result: requireAccount().absolute_index_sets(JSON.stringify(args[0])) };
    case 'scanBlocks': {
      // The blocks arrive as the node's raw response text: big integers survive.
      const [blocksResponse, unspent, nextKeyIndices, expectation] = args as [string, unknown[], unknown, unknown];
      const json = requireAccount().scan_blocks(blocksResponse, JSON.stringify(unspent), JSON.stringify(nextKeyIndices), JSON.stringify(expectation));
      return { result: JSON.parse(json) };
    }
    case 'scanMempoolKernel': {
      const [kernelResponse, unspent, nextKeyIndices, tipHeight] = args as [string, unknown[], unknown, number];
      const json = requireAccount().scan_mempool_kernel(kernelResponse, JSON.stringify(unspent), JSON.stringify(nextKeyIndices), tipHeight);
      return { result: JSON.parse(json) };
    }
    case 'planInputs': {
      const [unspent, request, nowMs] = args as [unknown[], unknown, number];
      const json = requireAccount().plan_inputs(JSON.stringify(unspent), JSON.stringify(request), nowMs);
      return { result: JSON.parse(json) };
    }
    case 'buildSend': {
      const [inputs, snapshotResponse, tipHeaderResponse, request, nowMs] = args as [unknown[], string, string, unknown, number];
      const plan = requireAccount().build_send(JSON.stringify(inputs), snapshotResponse, tipHeaderResponse, JSON.stringify(request), nowMs);
      const witness = plan.witness();
      const kernel = plan.kernel();
      const summary = JSON.parse(plan.summary());
      plan.free();
      return { result: { witness, kernel, summary }, transfer: [witness.buffer, kernel.buffer] };
    }
    case 'mockProofCollection': {
      const pc = m.mock_proof_collection(args[0] as Uint8Array);
      return { result: pc, transfer: [pc.buffer] };
    }
    case 'assembleSubmission': {
      const [kernel, proof] = args as [Uint8Array, Uint8Array];
      return { result: JSON.parse(m.assemble_submission(kernel, proof)) };
    }
    default:
      throw new Error(`unknown wallet operation ${op}`);
  }
}

self.onmessage = async ({ data }: MessageEvent<WorkerRequest>) => {
  const { id, op, args } = data;
  try {
    const { result, transfer } = await handle(op, args);
    const response: WorkerResponse = { id, ok: true, result };
    (self as unknown as Worker).postMessage(response, transfer ?? []);
  } catch (e) {
    const response: WorkerResponse = { id, ok: false, error: e instanceof Error ? e.message : String(e), errorName: e instanceof WrongPasswordError ? 'WrongPasswordError' : undefined };
    (self as unknown as Worker).postMessage(response);
  }
};
