// .npt names (names.rs): a short name for an address, written on the chain.
// The first claim of a name counts, for good. A node's announcement index
// finds the claims, so no server is asked but the wallet's own node.

import type { NameClaim, WalletCore } from '../backend/types';
import type { NodeClient } from '../node/rpc';
import type { Network } from '../storage/db';

/**
 * Names are for the test networks until a lookup no longer rests on one
 * node's word: it could hide the first claim, or make up a block with another.
 * The core refuses a claim on the main network too (send.rs).
 */
export const namesOn = (network: Network) => network !== 'main';

const NAME = /^[a-z0-9](?:[a-z0-9-]{1,30})[a-z0-9]\.npt$/;

/** The name typed as a recipient, `alice.npt`, or null. Only with its ending: "alice" alone may be a contact. */
export function nameIn(text: string): string | null {
  const name = text.trim().toLowerCase();
  return NAME.test(name) ? name.slice(0, -4) : null;
}

/** A name as typed when choosing one: with or without `.npt`. */
export function cleanName(text: string): string | null {
  return nameIn(`${text.trim().toLowerCase().replace(/\.npt$/, '')}.npt`);
}

/** What a send pays to claim `name` for `address`, one of the wallet's own (send.rs). */
export const nameClaim = (name: string, address: string) => `abyss-name:1:${name}:${address}`;

/** The claim in a recipient text, for showing it as what it is. */
export function readNameClaim(text: string): { name: string; address: string } | null {
  const m = /^abyss-name:1:([a-z0-9-]{3,32}):(\S+)$/.exec(text.trim());
  return m ? { name: m[1], address: m[2] } : null;
}

export class NoIndexError extends Error {
  constructor() {
    super('This node keeps no index of announcements, so it cannot look names up. Choose another node in Settings.');
    this.name = 'NoIndexError';
  }
}

type LookupNode = Pick<NodeClient, 'hasCoinIndex' | 'blockHeightsByFlags' | 'getBlocksRaw'>;

/** Who a name belongs to, or null when nobody has it. */
export async function lookUpName(node: LookupNode, core: Pick<WalletCore, 'nameFlags' | 'findName'>, name: string, network: string): Promise<NameClaim | null> {
  if (!core.nameFlags || !core.findName) throw new Error('This version of the app cannot look names up.');
  if (!(await node.hasCoinIndex())) throw new NoIndexError();
  const heights = [...new Set(await node.blockHeightsByFlags(await core.nameFlags(name)))].filter((h) => h > 0).sort((a, b) => a - b);
  for (const height of heights) {
    const blocks = await node.getBlocksRaw(height, height);
    const claim = await core.findName(blocks, name, network, { from: height, to: height, prev_hash: null, watch: [] });
    if (claim) return claim;
  }
  return null;
}
