// Statistics: what came in and went out by month, by year or in all, who
// was paid, what it was for, how the balance went, a monthly budget and a
// savings goal. All of it is worked out here, from History (util/stats.ts);
// nothing is asked of the node or of anyone else.

import { t } from '../i18n/translate';
import { ActionIcon, Button, Group, Paper, SegmentedControl, Stack, Text, TextInput, Title, UnstyledButton } from '@mantine/core';
import { IconChevronLeft, IconChevronRight } from '@tabler/icons-react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';

import { formatNau, NAU_PER_COIN, showNau, useApp } from '../app/AppContext';
import { errorText } from '../app/errorText';
import { useHistoryEntries } from '../app/historyEntries';
import { CATEGORIES, categoriesOf, useMoneyPlan, type Category, type MoneyPlan } from '../app/moneyPlan';
import { useQuote, type Quote } from '../app/price';
import { SEND_NOTE_MAX } from '../app/send';
import { Amount } from '../components/Amount';
import { Avatar } from '../components/Avatar';
import { BalanceChart, FlowChart } from '../components/FlowChart';
import { budgetTone, Meter } from '../components/Meter';
import { ErrorLine } from '../components/Notice';
import { Sheet } from '../components/Sheet';
import type { ContactRecord } from '../storage/db';
import { abbreviateAddress } from '../util/address';
import { decimalsProblem, typedTotalNau } from '../util/amount';
import { fiatOf, formatFiat } from '../util/fiat';
import { NARROW_SPACE } from '../util/format';
import type { HistoryEntry } from '../util/history';
import { ANY_TIME, periodLabel } from '../util/historyPeriod';
import { balancesOf, bucketsOf, byCategory, byRecipient, percentOf, periodAt, stepPeriod, summaryOf, type PeriodUnit } from '../util/stats';
import { formatDate } from '../util/time';

/** How many recipients are listed before the rest is one line. */
const RECIPIENTS_SHOWN = 5;

export function Stats() {
  const { services, account, utxos, loaded } = useApp();
  const entries = useHistoryEntries();
  const [plan, changePlan] = useMoneyPlan();
  const quote = useQuote(services.settings.fiatCurrency);
  const [contacts, setContacts] = useState<ContactRecord[]>([]);
  useEffect(() => {
    if (account) void services.contacts.list(account.id).then(setContacts, () => setContacts([]));
  }, [services, account]);
  const [hidden, setHidden] = useState(services.settings.hideBalance ?? false);
  const heldNau = useMemo(() => utxos.filter((u) => u.spentHeight === null).reduce((sum, u) => sum + BigInt(u.amountNau), 0n), [utxos]);
  return (
    <Stack gap="md">
      <UnstyledButton component={Link} to="/" state={{ keepPlace: true }} c="var(--v-accent-text)" fz="sm" className="vault-tap-link vault-tap-link-start vault-back-link">
        <IconChevronLeft size={16} aria-hidden />
        <span className="sr-only">Back to </span>
        Home
      </UnstyledButton>
      <Title order={2}>Statistics</Title>
      {!loaded || !plan ? (
        <Text c="dimmed">Adding up your payments…</Text>
      ) : hidden ? (
        // The shape of a chart says much of what the figures do, so none is drawn either.
        <Paper>
          <Stack align="flex-start">
            <Text>Amounts are hidden.</Text>
            <Button
              variant="light"
              onClick={() => {
                setHidden(false);
                void services.updateSettings({ hideBalance: false });
              }}
            >
              Show amounts
            </Button>
          </Stack>
        </Paper>
      ) : (
        <StatsView entries={entries} heldNau={heldNau} contacts={contacts} plan={plan} onPlan={changePlan} quote={quote} />
      )}
    </Stack>
  );
}

export interface StatsViewProps {
  entries: HistoryEntry[];
  /** What the wallet holds now, coins not spendable yet included. */
  heldNau: bigint;
  contacts: ContactRecord[];
  plan: MoneyPlan;
  onPlan: (change: (plan: MoneyPlan) => MoneyPlan) => Promise<void>;
  quote: Quote | null;
  now?: number;
}

export function StatsView({ entries, heldNau, contacts, plan, onPlan, quote, now: fixedNow }: StatsViewProps) {
  const now = fixedNow ?? Date.now();
  const [unit, setUnit] = useState<PeriodUnit>('month');
  const [period, setPeriod] = useState(() => periodAt('month', now));
  const [allRecipients, setAllRecipients] = useState(false);
  const [editing, setEditing] = useState<'budget' | 'goal' | null>(null);
  const oldest = entries.reduce((least, e) => Math.min(least, e.record.timestampMs), now);

  const total = summaryOf(entries, period);
  const before = unit === 'all' ? null : summaryOf(entries, stepPeriod(period, -1));
  const buckets = bucketsOf(entries, period, now);
  const balances = balancesOf(entries, buckets, heldNau, now);
  const recipients = byRecipient(entries, period);
  const categoryOf = categoriesOf(entries, plan);
  const categories = byCategory(entries, period, (e) => categoryOf(e).category);
  const label = period === ANY_TIME ? 'All time' : periodLabel(period);
  const fiat = (nau: bigint) => (quote ? formatFiat(fiatOf(nau, NAU_PER_COIN, quote.price), quote.currency) : null);
  // Months so far, for what one came to: from the first payment on, and none that have yet to come.
  const months = (() => {
    if (unit === 'month') return 0;
    const from = new Date(Math.max(oldest, unit === 'year' ? new Date(Number(period), 0, 1).getTime() : 0));
    const to = new Date(unit === 'year' ? Math.min(now, new Date(Number(period), 11, 31).getTime()) : now);
    return (to.getFullYear() - from.getFullYear()) * 12 + to.getMonth() - from.getMonth() + 1;
  })();

  const thisMonth = periodAt('month', now);
  const budgetNau = plan.budgetNau ? BigInt(plan.budgetNau) : null;
  const monthSpentNau = summaryOf(entries, thisMonth).spentNau;
  const budgetPercent = budgetNau ? percentOf(monthSpentNau, budgetNau) : 0;
  const goalNau = plan.goal ? BigInt(plan.goal.nau) : null;
  const nameOf = (address: string) => contacts.find((c) => c.address === address)?.name ?? null;

  const choose = (next: PeriodUnit) => {
    setUnit(next);
    // From a year back to a month: the newest month of it there is.
    setPeriod(next === 'month' && period.length === 4 && period !== periodAt('year', now) ? `${period}-12` : next === 'year' && period.includes('-') ? period.slice(0, 4) : periodAt(next, now));
    setAllRecipients(false);
  };
  const open = (key: string) => {
    setUnit(key.length === 4 ? 'year' : 'month');
    setPeriod(key);
  };

  return (
    <Stack gap="md">
      <SegmentedControl
        fullWidth
        aria-label="Period"
        value={unit}
        onChange={(v) => choose(v as PeriodUnit)}
        data={[
          { value: 'month', label: 'Month' },
          { value: 'year', label: 'Year' },
          { value: 'all', label: 'All' },
        ]}
      />
      {unit !== 'all' && (
        <div className="vault-period-step">
          <ActionIcon variant="subtle" size="lg" className="vault-tap" aria-label={unit === 'month' ? 'Month before' : 'Year before'} disabled={period <= periodAt(unit, oldest)} onClick={() => setPeriod(stepPeriod(period, -1))}>
            <IconChevronLeft size={20} />
          </ActionIcon>
          <Text fw={600} aria-live="polite">
            {label}
          </Text>
          <ActionIcon variant="subtle" size="lg" className="vault-tap" aria-label={unit === 'month' ? 'Month after' : 'Year after'} disabled={period >= periodAt(unit, now)} onClick={() => setPeriod(stepPeriod(period, 1))}>
            <IconChevronRight size={20} />
          </ActionIcon>
        </div>
      )}

      <Paper>
        <Stack gap="md">
          <div>
            <span className="vault-eyebrow">Spent</span>
            <div className="vault-balance">
              <Amount nau={total.spentNau} figure />
            </div>
            {total.spentNau > 0n && fiat(total.spentNau) && (
              <Text size="sm" c="dimmed">
                ≈ {fiat(total.spentNau)} at today's price
              </Text>
            )}
            {before && period > periodAt(unit, oldest) && (
              <Text size="sm" c="dimmed">
                {showNau(before.spentNau)} NPT in {periodLabel(stepPeriod(period, -1))}
              </Text>
            )}
          </div>
          <div className="vault-stat-grid">
            <Stat label="Received">
              <Amount nau={total.receivedNau} />
            </Stat>
            <Stat label="Change in balance">
              <Amount nau={total.receivedNau >= total.spentNau ? total.receivedNau - total.spentNau : total.spentNau - total.receivedNau} sign={total.receivedNau === total.spentNau ? undefined : total.receivedNau > total.spentNau ? '+' : '−'} />
            </Stat>
            <Stat label="Network fees">
              <Amount nau={total.feesNau} />
            </Stat>
            <Stat label="Payments">
              {total.sends} sent, {total.receipts} received
            </Stat>
            {months > 1 && (
              <Stat label="Spent a month, on average">
                ≈ {(Number(total.spentNau / BigInt(months)) / Number(NAU_PER_COIN)).toLocaleString('en-GB', { maximumFractionDigits: 2 }).replace(/,/g, NARROW_SPACE)} NPT
              </Stat>
            )}
            {total.largest && total.sends > 1 && (
              <Stat label="Largest send">
                <Amount nau={total.largest.shownNau} /> <span className="vault-stat-when">{formatDate(total.largest.record.timestampMs)}</span>
              </Stat>
            )}
          </div>
          {(total.waiting > 0 || total.feeless > 0) && (
            <Text size="sm" c="dimmed">
              {total.waiting > 0 && `${total.waiting === 1 ? 'One payment waits' : `${total.waiting} payments wait`} for a block and ${total.waiting === 1 ? 'is' : 'are'} not counted yet. `}
              {total.feeless > 0 && `The fee of ${total.feeless === 1 ? 'one send' : `${total.feeless} sends`} is not known: it is counted in what was spent.`}
            </Text>
          )}
        </Stack>
      </Paper>

      {total.sends + total.receipts === 0 ? (
        <Paper>
          <Text c="dimmed">{entries.length === 0 ? 'Your charts appear here with your first confirmed payment.' : `No confirmed payments in ${label}.`}</Text>
        </Paper>
      ) : (
        <>
          <Card title="In and out">
            <FlowChart key={period} buckets={buckets} onOpen={unit === 'month' ? undefined : open} />
          </Card>
          <Card title="Balance">
            <BalanceChart key={period} buckets={buckets} balances={balances} now={now} />
          </Card>
        </>
      )}

      {total.spentNau > 0n && (
        <Card title="What it was for">
          <Stack gap="sm">
            {categories
              .filter((c) => c.key !== null)
              .map((c) => (
                <ShareRow key={c.key} name={CATEGORIES[c.key as Category]} nau={c.nau} of={total.spentNau} />
              ))}
            {categories
              .filter((c) => c.key === null)
              .map((c) => (
                <ShareRow key="none" name="No category" nau={c.nau} of={total.spentNau} quiet />
              ))}
            {total.feesNau > 0n && <ShareRow name="Network fees" nau={total.feesNau} of={total.spentNau} quiet />}
          </Stack>
          <Text size="sm" c="dimmed">
            Set a send's category in its details, in History. Your next sends to the same person take it too.
          </Text>
        </Card>
      )}

      {recipients.length > 0 && (
        <Card title="Who you paid">
          <Stack gap="sm">
            {(allRecipients ? recipients : recipients.slice(0, RECIPIENTS_SHOWN)).map((r) => {
              const name = r.key ? nameOf(r.key) : null;
              return (
                <ShareRow
                  key={r.key ?? ''}
                  name={r.key === null ? 'Not recorded' : (name ?? abbreviateAddress(r.key))}
                  circle={r.key && name ? <Avatar name={name} address={r.key} /> : undefined}
                  note={`${r.count} ${r.count === 1 ? 'payment' : 'payments'}`}
                  nau={r.nau}
                  of={total.spentNau}
                  quiet={r.key === null}
                />
              );
            })}
          </Stack>
          {recipients.length > RECIPIENTS_SHOWN && (
            <UnstyledButton c="var(--v-accent-text)" fz="sm" className="vault-tap-link vault-tap-link-start" onClick={() => setAllRecipients((v) => !v)}>
              {allRecipients ? 'Show fewer' : `Show all ${recipients.length}`}
            </UnstyledButton>
          )}
        </Card>
      )}

      <Card title={`Budget for ${periodLabel(thisMonth)}`}>
        {budgetNau ? (
          <>
            <Text>
              {showNau(monthSpentNau)} of {showNau(budgetNau)} NPT spent
            </Text>
            <Meter percent={budgetPercent} tone={budgetTone(budgetPercent)} label="Budget spent" />
            <Text size="sm" className={budgetTone(budgetPercent) === 'over' ? 'vault-state-failed' : budgetTone(budgetPercent) === 'warn' ? 'vault-state-warn' : undefined} c={budgetTone(budgetPercent) === 'plain' ? 'dimmed' : undefined}>
              {monthSpentNau > budgetNau ? `Over by ${showNau(monthSpentNau - budgetNau)} NPT` : `${showNau(budgetNau - monthSpentNau)} NPT left${budgetTone(budgetPercent) === 'warn' ? ': nearly used up' : ''}`}
            </Text>
          </>
        ) : (
          <Text size="sm" c="dimmed">
            Choose how much to spend in a month, and see here how much is left. It does not stop a send.
          </Text>
        )}
        <Button variant="light" onClick={() => setEditing('budget')}>
          {budgetNau ? 'Change the budget' : 'Set a budget'}
        </Button>
      </Card>

      <Card title="Savings goal">
        {plan.goal && goalNau ? (
          <>
            <Text>
              {plan.goal.name && (
                <>
                  <bdi>{plan.goal.name}</bdi>:{' '}
                </>
              )}
              {showNau(heldNau)} of {showNau(goalNau)} NPT
            </Text>
            <Meter percent={percentOf(heldNau, goalNau)} label="Saved towards the goal" />
            <Text size="sm" c="dimmed">
              {heldNau >= goalNau ? 'You have reached it.' : `${Math.floor(percentOf(heldNau, goalNau))}% there, ${showNau(goalNau - heldNau)} NPT to go`}
            </Text>
          </>
        ) : (
          <Text size="sm" c="dimmed">
            Something to save up for: your balance is measured against it.
          </Text>
        )}
        <Button variant="light" onClick={() => setEditing('goal')}>
          {plan.goal ? 'Change the goal' : 'Set a goal'}
        </Button>
      </Card>

      <Text size="sm" c="dimmed">
        Worked out on this device. Budget, goal and categories stay here and in your backup file.
      </Text>

      <Sheet opened={editing !== null} onClose={() => setEditing(null)} title={editing === 'goal' ? 'Savings goal' : 'Monthly budget'}>
        {editing && <PlanForm key={editing} what={editing} plan={plan} onPlan={onPlan} onDone={() => setEditing(null)} />}
      </Sheet>
    </Stack>
  );
}

function Card({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Paper>
      <Stack gap="sm">
        <Title order={3}>{title}</Title>
        {children}
      </Stack>
    </Paper>
  );
}

function Stat({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <Text size="sm" c="dimmed">
        {label}
      </Text>
      <Text fw={600}>{children}</Text>
    </div>
  );
}

/** One part of what was spent: its name, its amount, and how much of the whole it is. */
function ShareRow({ name, nau, of, note, circle, quiet }: { name: string; nau: bigint; of: bigint; note?: string; circle?: ReactNode; quiet?: boolean }) {
  const percent = percentOf(nau, of);
  return (
    <div className="vault-share" data-quiet={quiet || undefined}>
      {circle}
      <div className="vault-share-body">
        <div className="vault-share-head">
          <bdi>{t(name)}</bdi>
          <span>
            <Amount nau={nau} />
          </span>
        </div>
        <div className="vault-share-bar" aria-hidden>
          <span style={{ width: `${Math.max(percent, 1)}%` }} />
        </div>
        <Text size="sm" c="dimmed">
          {percent < 1 ? 'Under 1' : Math.round(percent)}%{note ? ` · ${note}` : ''}
        </Text>
      </div>
    </div>
  );
}

/** Sets, changes or takes away the budget or the goal. */
function PlanForm({ what, plan, onPlan, onDone }: { what: 'budget' | 'goal'; plan: MoneyPlan; onPlan: StatsViewProps['onPlan']; onDone: () => void }) {
  const set = what === 'budget' ? plan.budgetNau : plan.goal?.nau;
  const [amount, setAmount] = useState(set ? formatNau(BigInt(set)) : '');
  const [name, setName] = useState(plan.goal?.name ?? '');
  const [amountError, setAmountError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const save = async (nau: bigint | null) => {
    setBusy(true);
    setError(null);
    try {
      await onPlan((now) => (what === 'budget' ? { ...now, budgetNau: nau?.toString() } : { ...now, goal: nau ? { name: name.trim(), nau: nau.toString() } : undefined }));
      onDone();
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        // A comma is a decimal point on many phones' keyboards.
        const text = amount.trim().replace(',', '.');
        const nau = typedTotalNau([text], NAU_PER_COIN);
        if (!nau) setAmountError(decimalsProblem(text) ?? 'Enter an amount, for example 25');
        else void save(nau);
      }}
    >
      <Stack>
        {what === 'goal' && <TextInput label="What for" placeholder="A bike" value={name} maxLength={SEND_NOTE_MAX} onChange={(e) => setName(e.currentTarget.value)} />}
        <TextInput
          label={what === 'budget' ? 'Spend in a month at most' : 'How much'}
          description={what === 'budget' ? 'Network fees count too. It starts again on the first of each month.' : 'In NPT.'}
          inputMode="decimal"
          autoComplete="off"
          rightSection={<span className="vault-unit">NPT</span>}
          rightSectionWidth={52}
          value={amount}
          error={amountError}
          errorProps={{ role: 'alert' }}
          onChange={(e) => {
            setAmount(e.currentTarget.value);
            setAmountError(null);
          }}
          data-autofocus
        />
        <Group grow>
          {set ? (
            <Button variant="default" disabled={busy} onClick={() => void save(null)}>
              Remove
            </Button>
          ) : (
            <Button variant="default" onClick={onDone}>
              Cancel
            </Button>
          )}
          <Button type="submit" loading={busy}>
            Save
          </Button>
        </Group>
        {error && <ErrorLine>{error}</ErrorLine>}
      </Stack>
    </form>
  );
}
