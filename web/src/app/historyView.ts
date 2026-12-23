// How History on Home was left, per wallet: the search, the quick filter, the
// period and how far "Show older" had gone, kept with the place Home returns to (App.tsx)
// so that coming back from another tab finds the same list. In memory only,
// and gone once the wallet locks or another wallet is chosen.

export interface HistoryView {
  shown: number;
  searching: boolean;
  query: string;
  listing: string;
  period: string;
}

const views = new Map<string, HistoryView>();

export function historyView(accountId: string): HistoryView | undefined {
  return views.get(accountId);
}

export function keepHistoryView(accountId: string, view: HistoryView): void {
  views.set(accountId, view);
}

export function forgetHistoryViews(): void {
  views.clear();
}
