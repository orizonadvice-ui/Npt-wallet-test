// What the person decided about their money, for Statistics: what a send
// was for, how much to spend in a month, and what they are saving up for.
// Kept on this device in the wallet's sealed log, and in its backup file; a
// category is kept by the first of the coins a send spent, as the notes on
// sends are (app/sentNotes.ts), so a restore finds it again.

import { useCallback, useEffect, useState } from 'react';

import type { WalletCore } from '../backend/types';
import type { HistoryRecord } from '../storage/db';
import type { HistoryEntry } from '../util/history';
import { useApp } from './AppContext';
import type { EngineParts } from './engineParts';
import { cleanNote } from './send';
import { COIN_KEY } from './sendDetails';
import { sentCoinOf } from './sentNotes';

/** The private note holding it. */
const MONEY_PLAN = 'moneyPlan';

export const CATEGORIES = {
  food: 'Food and drink',
  shopping: 'Shopping',
  home: 'Home and bills',
  transport: 'Transport',
  leisure: 'Leisure',
  services: 'Services',
  health: 'Health',
  gifts: 'Gifts',
  savings: 'Savings',
  other: 'Other',
} as const;
export type Category = keyof typeof CATEGORIES;
/** A send the person said has none, which the last send to the same person does not give one. */
const NONE = 'none';

export interface MoneyPlan {
  /** By coin key: a category, or 'none'. */
  categories: Record<string, Category | typeof NONE>;
  /** What to spend in a month at most, in nau. */
  budgetNau?: string;
  goal?: { name: string; nau: string };
}

export const NO_PLAN: MoneyPlan = { categories: {} };
const NAU = /^[1-9]\d{0,39}$/;

/** A plan from a backup file or the private note: only what reads as one survives. */
export function planFromFile(value: unknown): MoneyPlan {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return NO_PLAN;
  const { categories, budgetNau, goal } = value as { categories?: unknown; budgetNau?: unknown; goal?: unknown };
  const plan: MoneyPlan = { categories: {} };
  if (typeof categories === 'object' && categories !== null) {
    for (const [coin, category] of Object.entries(categories).slice(0, 5000)) {
      if (COIN_KEY.test(coin) && typeof category === 'string' && (category === NONE || Object.hasOwn(CATEGORIES, category))) plan.categories[coin] = category as Category;
    }
  }
  if (typeof budgetNau === 'string' && NAU.test(budgetNau)) plan.budgetNau = budgetNau;
  const { name, nau } = (typeof goal === 'object' && goal !== null ? goal : {}) as { name?: unknown; nau?: unknown };
  if (typeof nau === 'string' && NAU.test(nau)) plan.goal = { name: typeof name === 'string' ? cleanNote(name) : '', nau };
  return plan;
}

export const planIsEmpty = (plan: MoneyPlan) => Object.keys(plan.categories).length === 0 && !plan.budgetNau && !plan.goal;

/** A wallet's plan; an empty one where its private notes are not the engine's. */
export async function readPlan(core: WalletCore, engine: EngineParts, accountId: string): Promise<MoneyPlan> {
  if (engine.where(accountId, 'private') !== 'engine') return NO_PLAN;
  const notes = (await core.storeRead!(accountId, 'private')) as { key: string; value: unknown }[];
  return planFromFile(notes.find((n) => n.key === MONEY_PLAN)?.value);
}

/** Change a wallet's plan, from what is kept now rather than what a screen last read. Answers it as it now is. */
export async function changePlan(core: WalletCore, engine: EngineParts, accountId: string, change: (plan: MoneyPlan) => MoneyPlan): Promise<MoneyPlan> {
  if (engine.where(accountId, 'private') !== 'engine' || !core.storeCommit) throw new Error('This cannot be kept for this wallet on this device.');
  const plan = planFromFile(change(await readPlan(core, engine, accountId)));
  await core.storeCommit(accountId, [planIsEmpty(plan) ? { op: 'deletePrivate', key: MONEY_PLAN } : { op: 'putPrivate', key: MONEY_PLAN, value: plan }]);
  return plan;
}

/** Keep the plan a backup file brought. */
export async function keepPlan(core: WalletCore, engine: EngineParts, accountId: string, plan: MoneyPlan): Promise<void> {
  if (planIsEmpty(plan) || !core.storeCommit || engine.where(accountId, 'private') !== 'engine') return;
  await core.storeCommit(accountId, [{ op: 'putPrivate', key: MONEY_PLAN, value: plan }]);
}

/** The person's own choice for a send, or undefined. */
function chosenFor(record: HistoryRecord, plan: MoneyPlan): Category | typeof NONE | undefined {
  for (const coin of [...record.inputHashes].sort()) if (Object.hasOwn(plan.categories, coin)) return plan.categories[coin];
  return undefined;
}

/** The plan with a send's category set, or with null, said to have none. */
export function withCategory(plan: MoneyPlan, record: HistoryRecord, category: Category | null): MoneyPlan {
  const coin = sentCoinOf(record);
  if (!coin) return plan;
  const categories = { ...plan.categories };
  for (const each of record.inputHashes) delete categories[each];
  categories[coin] = category ?? NONE;
  return { ...plan, categories };
}

/**
 * What each send was for: as the person chose, or else as they last chose
 * for the same recipient (`guessed`). `entries` come newest first.
 */
export function categoriesOf(entries: HistoryEntry[], plan: MoneyPlan): (e: HistoryEntry) => { category: Category | null; guessed: boolean } {
  const last = new Map<string, Category>();
  const soleRecipient = (e: HistoryEntry) => (e.kind === 'sent' && (e.record.payments?.length ?? 0) < 2 ? e.record.recipient : null);
  for (const e of entries) {
    const to = soleRecipient(e);
    const chosen = to && !last.has(to) ? chosenFor(e.record, plan) : undefined;
    if (to && chosen && chosen !== NONE) last.set(to, chosen);
  }
  return (e) => {
    const chosen = e.kind === 'sent' ? chosenFor(e.record, plan) : NONE;
    if (chosen) return { category: chosen === NONE ? null : chosen, guessed: false };
    const guess = last.get(soleRecipient(e) ?? '') ?? null;
    return { category: guess, guessed: guess !== null };
  };
}

/** The open wallet's plan, and how to change it; null until it is read. */
export function useMoneyPlan(): [MoneyPlan | null, (change: (plan: MoneyPlan) => MoneyPlan) => Promise<void>] {
  const { services, account } = useApp();
  const id = account?.id;
  const [read, setRead] = useState<{ id: string; plan: MoneyPlan } | null>(null);
  useEffect(() => {
    if (!id) return;
    let live = true;
    const keep = (plan: MoneyPlan) => live && setRead({ id, plan });
    void readPlan(services.core, services.accounts.engine, id).then(keep, () => keep(NO_PLAN));
    return () => {
      live = false;
    };
  }, [services, id]);
  const change = useCallback(
    async (how: (plan: MoneyPlan) => MoneyPlan) => {
      if (id) setRead({ id, plan: await changePlan(services.core, services.accounts.engine, id, how) });
    },
    [services, id],
  );
  return [read && read.id === id ? read.plan : null, change];
}
