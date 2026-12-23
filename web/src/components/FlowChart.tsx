// Money in and money out over a period, as bars side by side, and the
// balance as a line. Drawn by hand: two small forms do not need a library.
// The colours are --v-chart-in and --v-chart-out (global.css), told apart
// by the legend and by the figures above the bars, never by colour alone.

import { Text } from '@mantine/core';
import { useState } from 'react';

import { showNau } from '../app/AppContext';
import { formatDate } from '../util/time';
import type { Bucket } from '../util/stats';
import { speakNau } from './Amount';

const share = (nau: bigint, top: bigint) => (top > 0n ? Number((nau * 10_000n) / top) / 100 : 0);

/** Which labels fit under the parts: all of a few, or about six of many. */
function labelled(i: number, count: number): boolean {
  if (count <= 12) return true;
  return i === 0 || (i + 1) % 5 === 0;
}

export function FlowChart({ buckets, onOpen }: { buckets: Bucket[]; onOpen?: (key: string) => void }) {
  const [picked, setPicked] = useState<string | null>(null);
  const top = buckets.reduce((most, b) => [most, b.receivedNau, b.spentNau].reduce((x, y) => (y > x ? y : x)), 0n);
  const active = buckets.filter((b) => b.receivedNau > 0n || b.spentNau > 0n);
  // The bar asked for; until one is, the newest with something in it.
  const shown = buckets.find((b) => b.key === picked) ?? active.at(-1);
  return (
    <div className="vault-chart">
      <div className="vault-chart-legend">
        <span>
          <i className="in" aria-hidden /> Received
        </span>
        <span>
          <i className="out" aria-hidden /> Spent
        </span>
      </div>
      {shown && (
        <div className="vault-chart-reading" role="status">
          <Text size="sm" fw={600}>
            {shown.label}
          </Text>
          <Text size="sm" c="dimmed">
            Received {showNau(shown.receivedNau)} · Spent {showNau(shown.spentNau)} NPT
          </Text>
          {onOpen && active.includes(shown) && (
            <button type="button" className="vault-chart-open" onClick={() => onOpen(shown.key)}>
              Open {shown.label}
            </button>
          )}
        </div>
      )}
      <div className="vault-chart-plot" role="group" aria-label="Received and spent over time">
        <span className="vault-chart-top" aria-hidden>
          {showNau(top)}
        </span>
        {buckets.map((b, i) => (
          <button
            type="button"
            key={b.key}
            className="vault-chart-slot"
            data-on={b === shown || undefined}
            tabIndex={active.includes(b) ? 0 : -1}
            aria-label={`${b.label}: received ${speakNau(b.receivedNau)}, spent ${speakNau(b.spentNau)} NPT`}
            aria-pressed={b === shown}
            onClick={() => setPicked(b.key)}
            onPointerEnter={(e) => e.pointerType === 'mouse' && setPicked(b.key)}
          >
            <span className="vault-chart-bars" aria-hidden>
              <span className="in" style={{ height: `${share(b.receivedNau, top)}%` }} />
              <span className="out" style={{ height: `${share(b.spentNau, top)}%` }} />
            </span>
            <span className="vault-chart-tick" aria-hidden>
              {labelled(i, buckets.length) ? b.short : ''}
            </span>
          </button>
        ))}
      </div>
      {/* The same figures as a table, for whoever would rather read them. */}
      <details className="vault-chart-table">
        <summary>Show as a table</summary>
        <table>
          <thead>
            <tr>
              <th scope="col">When</th>
              <th scope="col">Received</th>
              <th scope="col">Spent</th>
            </tr>
          </thead>
          <tbody>
            {active.map((b) => (
              <tr key={b.key}>
                <th scope="row">{b.label}</th>
                <td>{showNau(b.receivedNau)}</td>
                <td>{showNau(b.spentNau)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </div>
  );
}

/** The balance at the end of each part of a period, from nothing up. */
export function BalanceChart({ buckets, balances, now }: { buckets: Bucket[]; balances: bigint[]; now: number }) {
  const [at, setAt] = useState<number | null>(null);
  const top = balances.reduce((most, nau) => (nau > most ? nau : most), 0n);
  const last = balances.length - 1;
  const i = Math.min(at ?? last, last);
  const x = (n: number) => (last === 0 ? 100 : (100 * n) / last);
  const y = (nau: bigint) => 100 - share(nau > 0n ? nau : 0n, top);
  const line = balances.map((nau, n) => `${x(n)},${y(nau)}`).join(' ');
  const when = i === last && (buckets[i]?.endMs ?? 0) > now ? 'Now' : `End of ${buckets.length > 12 ? formatDate((buckets[i]?.endMs ?? now) - 1) : (buckets[i]?.label ?? '')}`;
  return (
    <div className="vault-chart">
      <div className="vault-chart-reading" role="status">
        <Text size="sm" fw={600}>
          {when}
        </Text>
        <Text size="sm" c="dimmed">
          {showNau(balances[i])} NPT
        </Text>
      </div>
      <div className="vault-chart-line">
        <span className="vault-chart-top" aria-hidden>
          {showNau(top)}
        </span>
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden>
          <polygon points={`${x(0)},100 ${line} 100,100`} />
          <polyline points={line} />
        </svg>
        <div className="vault-chart-dots" aria-hidden>
          <span className="vault-chart-dot" style={{ left: `${x(i)}%`, top: `${y(balances[i])}%` }} />
        </div>
        <input type="range" min={0} max={last} value={i} disabled={last === 0} onChange={(e) => setAt(Number(e.currentTarget.value))} aria-label="Balance over time" aria-valuetext={`${when}: ${speakNau(balances[i])} NPT`} />
      </div>
      <div className="vault-chart-ends" aria-hidden>
        <span>{buckets[0]?.label}</span>
        <span>{last > 0 ? ((buckets[last]?.endMs ?? 0) > now ? 'Now' : buckets[last]?.label) : ''}</span>
      </div>
    </div>
  );
}
