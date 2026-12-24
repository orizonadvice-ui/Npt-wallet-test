// A recovery part as text, for its QR code and for copying:
//   abyss-part:1:<number>:<of>:<needed>:<split>:<check>:<18 words joined by ->
// The core makes the values (crates/vault-core/src/recovery.rs).

import type { RecoveryPart } from '../backend/types';

const PART = /^abyss-part:1:(\d{1,2}):(\d{1,2}):(\d{1,2}):([0-9a-f]{8}):([0-9a-f]{8}):([a-z]+(?:-[a-z]+){17})$/;

export function partText(part: RecoveryPart): string {
  return ['abyss-part', 1, part.index, part.of, part.need, part.set ?? '', part.check ?? '', part.words.join('-')].join(':');
}

/** The part a scanned or pasted text holds, or null when it is something else. */
export function readPart(text: string): RecoveryPart | null {
  const m = PART.exec(text.trim().toLowerCase().replace(/\s+/g, ''));
  if (!m) return null;
  return { index: Number(m[1]), of: Number(m[2]), need: Number(m[3]), set: m[4], check: m[5], words: m[6].split('-') };
}
