import type { Kernel } from '../core/kernel.js';
import type { TransportStatus } from '../core/types.js';
import type { Transport } from '../transports/contract.js';

export type PathVerdict = 'alive' | 'reachable' | 'lost' | 'down';

export interface CheckedTransport extends Transport {
  ensureAlive(giveUp?: Promise<unknown>, pathHolds?: () => boolean): Promise<TransportStatus>;
}

export interface PathCheckOptions {
  readonly kernel: Kernel;
  readonly transports: readonly CheckedTransport[];
  readonly dial: (url: string, signal: AbortSignal) => Promise<unknown>;
  readonly onSilent?: () => void;
  readonly onChecked?: (transport: CheckedTransport, before: TransportStatus, after: TransportStatus) => void;
  readonly silentAfterMs?: number;
  readonly answerGraceMs?: number;
  readonly doubtAfterMs?: number;
}

export interface PathCheck {
  run(routine?: boolean): Promise<PathVerdict>;
  holds(): Promise<boolean> | null;
  dispose(): void;
}

const DEFAULT_SILENT_AFTER_MS = 300;
// a radio that just woke up loses the first packets, the old socket repeats them a moment later
const DEFAULT_ANSWER_GRACE_MS = 500;
const DEFAULT_DOUBT_AFTER_MS = 1_000;

interface Running {
  readonly verdict: Promise<PathVerdict>;
  readonly holds: Promise<boolean>;
  stop(): void;
}

export function createPathCheck(options: PathCheckOptions): PathCheck {
  const silentAfterMs = options.silentAfterMs ?? DEFAULT_SILENT_AFTER_MS;
  const answerGraceMs = options.answerGraceMs ?? DEFAULT_ANSWER_GRACE_MS;
  const doubtAfterMs = options.doubtAfterMs ?? DEFAULT_DOUBT_AFTER_MS;
  let running: Running | null = null;

  function start(routine: boolean): Running {
    const phase = options.kernel.phase;
    const url = phase.kind === 'online' ? phase.target.endpoint.url : null;
    const wasUp = options.transports.some((transport) => transport.health().up);
    const dialing = new AbortController();
    const timers = new Set<ReturnType<typeof setTimeout>>();
    let open = options.transports.length;
    let settled = false;
    let alive = false;

    let settleVerdict!: (verdict: PathVerdict) => void;
    let settleHolds!: (holds: boolean) => void;
    let redial!: () => void;
    const verdict = new Promise<PathVerdict>((resolve) => (settleVerdict = resolve));
    const holds = new Promise<boolean>((resolve) => (settleHolds = resolve));
    const giveUp = new Promise<void>((resolve) => (redial = resolve));

    function after(ms: number, fn: () => void): void {
      timers.add(setTimeout(fn, ms));
    }

    function finish(result: PathVerdict): void {
      if (settled) return;
      settled = true;
      alive = result === 'alive';
      dialing.abort();
      for (const timer of timers) clearTimeout(timer);
      settleHolds(result === 'alive' || result === 'reachable');
      settleVerdict(result);
    }

    function askElsewhere(): void {
      options.onSilent?.();
      if (url === null) return;
      options.dial(url, dialing.signal).then(
        () => {
          if (settled) return;
          settleHolds(true);
          after(answerGraceMs, () => {
            finish('reachable');
            redial();
          });
        },
        () => {},
      );
    }

    if (wasUp) {
      after(silentAfterMs, askElsewhere);
      after(doubtAfterMs, () => settleHolds(false));
    }

    for (const transport of options.transports) {
      const before = transport.health();
      let wentDown = !before.up;
      const off = transport.on('down', () => {
        wentDown = true;
        done();
      });
      let counted = false;
      function done(): void {
        if (counted) return;
        counted = true;
        off();
        if (!wentDown) finish('alive');
        else if (--open === 0) finish(wasUp ? 'lost' : 'down');
      }
      // the redial after a proven death can take as long as the network is gone, the down event counts first
      if (wentDown) done();
      transport
        .ensureAlive(giveUp, routine ? () => alive : undefined)
        .then((status) => {
          options.onChecked?.(transport, before, status);
          done();
        })
        .catch(() => {
          wentDown = true;
          done();
        });
    }

    return { verdict, holds, stop: () => finish('down') };
  }

  return {
    run(routine = false) {
      if (running) return running.verdict;
      const current = start(routine);
      running = current;
      current.verdict.then(() => {
        if (running === current) running = null;
      });
      return current.verdict;
    },
    holds: () => running?.holds ?? null,
    dispose: () => running?.stop(),
  };
}

export function dialWebSocket(url: string, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url);
    signal.addEventListener('abort', () => socket.close(), { once: true });
    socket.onopen = () => {
      socket.close();
      resolve();
    };
    socket.onerror = () => reject(new Error('dial failed'));
    socket.onclose = () => reject(new Error('dial closed'));
  });
}
