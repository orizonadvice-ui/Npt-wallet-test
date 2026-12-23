// Statistics with made-up payments, to look at while working on it:
// `npx vite --mode desktop`, then /preview/stats.html?unit=Year&scheme=dark.
// Not part of any build.

import '@mantine/core/styles.css';
import '../src/global.css';

import { Container, MantineProvider } from '@mantine/core';
import { useState } from 'react';
import { createRoot } from 'react-dom/client';

import type { MoneyPlan } from '../src/app/moneyPlan';
import { StatsView } from '../src/screens/Stats';
import type { ContactRecord } from '../src/storage/db';
import { theme } from '../src/theme';
import type { HistoryEntry } from '../src/util/history';

const NPT = 4n * 10n ** 30n;
const asked = new URLSearchParams(location.search);
const now = new Date(2026, 11, 23, 15).getTime();
const people = ['nolgam1alice', 'nolgam1bob', 'nolgam1market', 'nolgam1rent', 'nolgam1club', 'nolgam1taxi', 'nolgam1unknownperson000000000000'];
const entries: HistoryEntry[] = [];
let heldNau = 0n;
for (let i = 0; i < 90; i++) {
  const received = i % 6 === 5;
  const nau = (NPT * BigInt(received ? 90 + ((i * 7) % 40) : 3 + ((i * 13) % 23))) / 2n;
  const fee = received ? 0n : NPT / 20n;
  const at = now - i * 3.7 * 86_400_000;
  heldNau += received ? nau : -(nau + fee);
  entries.push({
    kind: received ? 'received' : 'sent',
    shownNau: nau + fee,
    netNau: received ? nau : -(nau + fee),
    changeNau: null,
    folded: [],
    ownPayments: [],
    record: { key: String(i), kind: received ? 'received' : 'sent', status: i === 0 ? 'pending' : 'confirmed', timestampMs: at, amountNau: String(nau), feeNau: received ? null : String(fee), recipient: received ? null : people[i % 7], inputHashes: received ? [] : [`${i.toString(16)}:1`] },
  } as unknown as HistoryEntry);
}
heldNau += 40n * NPT;
const contacts = ['Alice', 'Bob', 'Corner market', 'Landlord', 'Chess club'].map((name, i) => ({ name, address: people[i] })) as unknown as ContactRecord[];

function Page() {
  const [plan, setPlan] = useState<MoneyPlan>({
    categories: { '1:1': 'gifts', '2:1': 'food', '3:1': 'home', '4:1': 'leisure' },
    budgetNau: String(NPT * 40n),
    goal: { name: 'A bike', nau: String(heldNau * 2n) },
  });
  return (
    <Container size="xs" py="md" component="main" className="vault-main">
      <StatsView entries={asked.has('empty') ? [] : entries} heldNau={heldNau} contacts={contacts} plan={plan} onPlan={async (change) => setPlan(change)} quote={{ currency: 'eur', price: 0.12, at: now, source: 'CoinGecko' }} now={now} />
    </Container>
  );
}

createRoot(document.getElementById('root')!).render(
  <MantineProvider theme={theme} forceColorScheme={asked.get('scheme') === 'dark' ? 'dark' : 'light'}>
    <Page />
  </MantineProvider>,
);
const unit = asked.get('unit');
if (unit) setTimeout(() => [...document.querySelectorAll('label')].find((l) => l.textContent === unit)?.click(), 300);
