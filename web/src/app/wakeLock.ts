// Keeping the screen on for as long as something needs it.
//
// The browser lets a screen wake lock go whenever the page is hidden, even
// for a moment (a notification pulled down, a glance at another app), and
// does not give it back: it has to be asked for again each time the page
// returns. Asked for once, a lock quietly lapses, the screen dims, the
// phone locks, and a locked phone suspends the page. So this asks again on
// every return, and says when the browser refuses outright (battery saver,
// or no support), which is worth telling the person rather than guessing.

import { useEffect, useState } from 'react';

import { ANDROID } from './platform';

// In the Android app the shell keeps the window's screen on; the web view's
// own wake lock is not to be relied on there. How many callers want it: the
// screen stays on from the first until the last one lets go.
let wanting = 0;

function keepScreenOn(on: boolean): Promise<void> {
  return import('../backend/native/appClient').then(({ keepAwake }) => keepAwake(on));
}

export type WakeLockState = 'off' | 'held' | 'refused';

export function useScreenWakeLock(active: boolean): WakeLockState {
  const [state, setState] = useState<WakeLockState>('off');

  useEffect(() => {
    if (!active) {
      setState('off');
      return;
    }
    if (ANDROID) {
      let gone = false;
      wanting += 1;
      keepScreenOn(true).then(
        () => !gone && setState('held'),
        () => !gone && setState('refused'),
      );
      return () => {
        gone = true;
        wanting -= 1;
        if (wanting === 0) void keepScreenOn(false).catch(() => undefined);
      };
    }
    if (typeof navigator === 'undefined' || !navigator.wakeLock) {
      setState('refused');
      return;
    }
    let lock: WakeLockSentinel | null = null;
    let ended = false;
    const hold = async () => {
      if (ended || document.visibilityState !== 'visible' || (lock && !lock.released)) return;
      try {
        const got = await navigator.wakeLock.request('screen');
        if (ended) {
          void got.release().catch(() => undefined);
          return;
        }
        lock = got;
        setState('held');
      } catch {
        setState('refused');
      }
    };
    void hold();
    document.addEventListener('visibilitychange', hold);
    return () => {
      ended = true;
      document.removeEventListener('visibilitychange', hold);
      void lock?.release().catch(() => undefined);
    };
  }, [active]);

  return state;
}
