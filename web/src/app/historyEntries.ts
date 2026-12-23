// History's entries, one per transaction, worked out the same for every
// screen that reads them: History itself, and Receive, whose count of the
// payments to an address is a count of these.

import { useEffect, useMemo, useState } from 'react';

import { useApp } from './AppContext';
import { readSendDetails, withSendDetails } from './sendDetails';
import type { SendDetails } from '../storage/db';
import { groupHistory, type HistoryEntry } from '../util/history';

export function useHistoryEntries(): HistoryEntry[] {
  const { services, account, history, utxos } = useApp();
  // What a backup file kept of the sends a restore finds only as coins that went.
  const [sendDetails, setSendDetails] = useState<SendDetails[]>([]);
  useEffect(() => {
    if (!account) return;
    void readSendDetails(services.core, services.accounts.engine, account.id).then(setSendDetails, () => setSendDetails([]));
  }, [services, account]);
  return useMemo(() => groupHistory(withSendDetails(history, sendDetails), utxos), [history, sendDetails, utxos]);
}
