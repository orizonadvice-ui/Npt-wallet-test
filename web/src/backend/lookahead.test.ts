import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { SCAN_LOOKAHEAD } from './types';

interface CoreModule {
  initSync(input: { module: BufferSource }): unknown;
  generate_phrase(): string[];
  Account: new (words: string[], network: string) => { announcement_flags(nextKeyIndices: string): string; free(): void };
}

describe('how far a scan looks', () => {
  it('is in the core what the screens say it is', async () => {
    const core = (await import('../../public/wasm/core/vault_core.js')) as unknown as CoreModule;
    core.initSync({ module: readFileSync(new URL('../../public/wasm/core/vault_core_bg.wasm', import.meta.url)) });
    const account = new core.Account(core.generate_phrase(), 'main');
    try {
      // Every kind's keys from 0 to the next unused one plus the reach.
      const next = { generation: 1, ec_hybrid: 0, viewing: 0, symmetric: 0 };
      const asked = JSON.parse(account.announcement_flags(JSON.stringify(next))) as unknown[];
      expect(asked.length).toBe(4 * (SCAN_LOOKAHEAD + 1) + next.generation);
    } finally {
      account.free();
    }
  });
});
