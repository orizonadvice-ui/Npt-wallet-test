// What the native shell does for the app around the wallet: the things a
// web view cannot do well by itself.

import { call } from './bridge';

/**
 * Offers the system's Save dialog for `contents`, suggesting
 * `suggestedName`, and writes the file where the person chooses. The shell
 * opens the dialog itself, so the page never names a path. Resolves to the
 * path saved to, or null when the person cancelled. On Android the dialog
 * is a screen of its own that hides the app, so `lock` waits for it.
 */
export async function saveFile(suggestedName: string, contents: string, lock: LockHold): Promise<string | null> {
  lock.holdBackgroundLock();
  try {
    return await call<string | null>('app_save_file', { suggestedName, contents });
  } finally {
    lock.releaseBackgroundLock();
  }
}

/** The part of the account service that keeps the wallet from locking behind a system screen. */
interface LockHold {
  holdBackgroundLock(): void;
  releaseBackgroundLock(): void;
}

/** Opens one of the project's pages in the system's browser; the shell refuses any other. */
export function openUrl(url: string): Promise<void> {
  return call<void>('app_open_url', { url });
}

/** On Android, keeps the window out of screenshots and the recent-apps preview while `on`. */
export function secureScreen(on: boolean): Promise<void> {
  return call<void>('app_secure_screen', { on });
}

/** On Android, the space the system bars and a camera cutout take on each side, in CSS pixels. */
export function insets(): Promise<Record<'top' | 'right' | 'bottom' | 'left', number>> {
  return call('app_insets');
}

/** On Android, keeps the screen on while `on`. */
export function keepAwake(on: boolean): Promise<void> {
  return call<void>('app_keep_awake', { on });
}

/** On Android, copies a secret marked as one, cleared from the clipboard after a minute. */
export function copySecret(text: string): Promise<void> {
  return call<void>('device_copy_secret', { text });
}

/** Whether the page can go through Tor here, and whether it does. */
export interface TorState {
  supported: boolean;
  on: boolean;
}

/** Whether requests go through Tor, as last answered: a node's .onion address is asked only then (node/rpc.ts). */
let torOn = false;
export const torInForce = () => torOn;
const noted = (state: TorState): TorState => {
  torOn = state.on;
  return state;
};

/** On Android, puts the saved Tor choice in force. Resolves once it is; rejects when Tor is on and cannot be used. */
export function applyTor(): Promise<TorState> {
  return call<TorState>('device_tor_apply').then(noted);
}

/** On Android, sends every request of the page through Orbot, or stops doing so. */
export function setTor(on: boolean): Promise<TorState> {
  return call<TorState>('device_tor_set', { on }).then(noted);
}

/** On Android, whether a fingerprint or face that can guard a key is enrolled. */
export function biometricAvailable(): Promise<boolean> {
  return call<boolean>('device_biometric_available');
}

/** Asks for a fingerprint and makes a secret only that opens again. Both parts are base64; `sealed` is safe to store. */
export function biometricSeal(id: string): Promise<{ secret: string; sealed: string }> {
  return call('device_biometric_seal', { id });
}

/** Asks for a fingerprint and gives back the secret (base64) behind `sealed`. */
export function biometricOpen(id: string, sealed: string): Promise<string> {
  return call<string>('device_biometric_open', { id, sealed });
}

/** Erases the key behind a sealed secret. */
export function biometricForget(id: string): Promise<void> {
  return call<void>('device_biometric_forget', { id });
}

/** Whether the phone looks for payments while the app is closed, and may say so. */
export interface WatchState {
  on: boolean;
  allowed: boolean;
}

export function watchState(): Promise<WatchState> {
  return call<WatchState>('device_watch_state');
}

/** Asks the person, where Android wants it, whether the app may notify them. */
export async function watchAllow(lock: LockHold): Promise<WatchState> {
  lock.holdBackgroundLock();
  try {
    return await call<WatchState>('device_watch_allow');
  } finally {
    lock.releaseBackgroundLock();
  }
}

/** Look from `height` on, with the app closed, for blocks that carry one of `marks` (app/watch.ts). */
export function watchKeep(node: string, marks: string[], height: number): Promise<WatchState> {
  return call<WatchState>('device_watch_keep', { node, marks, height });
}

export function watchForget(): Promise<WatchState> {
  return call<WatchState>('device_watch_forget');
}
