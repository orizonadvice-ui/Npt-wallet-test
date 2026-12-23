// The prover, when the shell hosts it.
//
// One command runs the whole proof and returns the collection; a channel
// carries the sub-proof events while it runs. Nothing here needs
// cross-origin isolation or SharedArrayBuffer, because the threads belong to
// rayon on the device rather than to the page.

import { Channel } from '@tauri-apps/api/core';

import { ProofCancelledError } from '../proving';
import type { Prover, ProveOutcome, ProveProgress, ProveRequest } from '../types';
import { call, fromBase64, toBase64 } from './bridge';

/** Sub-proof events, as the shell sends them. The same shape the worker posts. */
type ProveEvent =
  | { kind: 'ready'; total: number; threads: number }
  | { kind: 'started'; name: string; index: number; total: number }
  | { kind: 'finished'; name: string; index: number; total: number; millis: number; memoryBytes: number };

interface WireOutcome {
  proofCollection: string;
  memoryBytes: number;
  threads: number;
}

export class NativeProverClient implements Prover {
  /** Rejects the running proof. Null when none is running. */
  private rejectRunning: ((e: Error) => void) | null = null;
  /** The shell's call for the running proof. */
  private runningCall: Promise<unknown> | null = null;
  /**
   * A stopped proof the shell is still finishing: it ends at the end of the
   * step it is on, not at once. The next proof waits for it, so two never
   * share the device's cores or the one flag that stops them.
   */
  private stopping: Promise<void> | null = null;

  /**
   * Every core the device reports. There is no cross-origin isolation to
   * check: the shell's threads are not the page's. The shell may still know
   * better and clamp this.
   */
  defaultThreads(): number {
    return navigator.hardwareConcurrency ?? 4;
  }

  prove(request: ProveRequest, onProgress: (p: ProveProgress) => void): Promise<ProveOutcome> {
    if (this.rejectRunning) throw new Error('a proof is already running');
    const before = this.stopping;
    if (!before) return this.start(request, onProgress);
    // Cancellable while it waits, like the proof it waits to become.
    return new Promise<ProveOutcome>((resolve, reject) => {
      let cancelled = false;
      this.rejectRunning = (e) => {
        cancelled = true;
        reject(e);
      };
      void before.then(() => {
        if (cancelled) return;
        this.rejectRunning = null;
        this.start(request, onProgress).then(resolve, reject);
      });
    });
  }

  private start(request: ProveRequest, onProgress: (p: ProveProgress) => void): Promise<ProveOutcome> {
    const started = performance.now();
    let threads = 0;
    let elapsedMs = 0;

    const channel = new Channel<ProveEvent>();
    channel.onmessage = (event) => {
      switch (event.kind) {
        case 'ready':
          threads = event.threads;
          onProgress({ index: 0, total: event.total, name: '', elapsedSeconds: 0, memoryMb: 0, threads });
          break;
        case 'started':
          onProgress({ index: event.index, total: event.total, name: event.name, elapsedSeconds: elapsedMs / 1000, memoryMb: 0, threads });
          break;
        case 'finished':
          elapsedMs += event.millis;
          onProgress({ index: event.index + 1, total: event.total, name: event.name, elapsedSeconds: elapsedMs / 1000, memoryMb: event.memoryBytes / 1048576, threads });
          break;
      }
    };

    const running = call<WireOutcome>('prover_prove', {
      witness: toBase64(request.witness),
      network: request.network,
      blockHeight: request.blockHeight,
      threads: request.threads,
      onEvent: channel,
    }).then((wire) => ({
      proofCollection: fromBase64(wire.proofCollection),
      seconds: (performance.now() - started) / 1000,
      memoryMb: wire.memoryBytes / 1048576,
      threads: wire.threads,
    }));
    this.runningCall = running;

    // Cancelling settles this promise even though the shell may take a
    // moment to notice, so the send flow's `finally` runs at once and the
    // deferred auto-lock is put back.
    return new Promise<ProveOutcome>((resolve, reject) => {
      this.rejectRunning = reject;
      const finish = () => {
        this.rejectRunning = null;
        if (this.runningCall === running) this.runningCall = null;
      };
      running.then(
        (outcome) => {
          finish();
          resolve(outcome);
        },
        (e: Error) => {
          finish();
          // The first line only. A VM error prints the machine's state after
          // it, and the state of a proof about spending holds what unlocks
          // the coins; that text would be shown, stored and pasted into bug
          // reports.
          reject(new Error((e.message.split(/\r?\n/)[0] ?? '').slice(0, 300) || 'The prover failed.'));
        },
      );
    });
  }

  cancel(): void {
    const reject = this.rejectRunning;
    this.rejectRunning = null;
    if (!reject) return;
    const running = this.runningCall;
    this.runningCall = null;
    if (running) {
      const done: Promise<void> = running.then(
        () => undefined,
        () => undefined,
      );
      this.stopping = done;
      void done.then(() => {
        if (this.stopping === done) this.stopping = null;
      });
    }
    void call('prover_cancel').catch(() => {});
    reject(new ProofCancelledError());
  }
}
