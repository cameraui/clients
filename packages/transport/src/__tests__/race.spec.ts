import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RaceFirstError, raceFirst } from '../race.js';

import type { Endpoint } from '../core/types.js';
import type { RaceCandidate } from '../race.js';

const LAN: Endpoint = { url: 'https://lan.local:3443', mode: 'direct-lan' };
const WAN: Endpoint = { url: 'https://wan.example.com', mode: 'direct-wan' };

function deferred<T>(): { promise: Promise<T>; resolve: (v: T) => void; reject: (e: unknown) => void } {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('raceFirst — happy paths', () => {
  it('resolves with the first successful candidate', async () => {
    const fast = deferred<string>();

    const candidates: RaceCandidate<string>[] = [
      { endpoint: LAN, run: () => new Promise<string>(() => {}) },
      { endpoint: WAN, run: () => fast.promise },
    ];

    const racePromise = raceFirst(candidates);
    fast.resolve('hit-wan');

    await expect(racePromise).resolves.toEqual({ endpoint: WAN, value: 'hit-wan' });
  });

  it('aborts losing candidates when the winner resolves', async () => {
    const aborts: AbortSignal[] = [];

    const candidates: RaceCandidate<string>[] = [
      {
        endpoint: LAN,
        run: (signal) => {
          aborts.push(signal);
          return new Promise<string>((_, rej) => {
            signal.addEventListener('abort', () => rej(new Error('aborted')));
          });
        },
      },
      {
        endpoint: WAN,
        run: () => Promise.resolve('win'),
      },
    ];

    await raceFirst(candidates);
    // let the loser's abort propagate
    await Promise.resolve();
    expect(aborts[0]!.aborted).toBe(true);
  });

  it('single candidate still races (timer + abort path)', async () => {
    const candidates: RaceCandidate<string>[] = [{ endpoint: LAN, run: () => Promise.resolve('solo') }];
    await expect(raceFirst(candidates)).resolves.toEqual({ endpoint: LAN, value: 'solo' });
  });
});

describe('raceFirst — failure semantics', () => {
  it('rejects with all-failed when every candidate errors', async () => {
    const candidates: RaceCandidate<string>[] = [
      { endpoint: LAN, run: () => Promise.reject(new Error('lan-down')) },
      { endpoint: WAN, run: () => Promise.reject(new Error('wan-down')) },
    ];

    await expect(raceFirst(candidates)).rejects.toMatchObject({
      name: 'RaceFirstError',
      kind: 'all-failed',
    });
  });

  it('short-circuits on the first matching error and surfaces the matched endpoint', async () => {
    const candidates: RaceCandidate<string>[] = [
      {
        endpoint: LAN,
        run: () => Promise.reject(Object.assign(new Error('lan'), { kind: 'needs-auth' })),
      },
      { endpoint: WAN, run: () => new Promise<string>(() => {}) },
    ];

    const race = raceFirst(candidates, {
      shortCircuit: (e) => (e as { kind?: string }).kind === 'needs-auth',
    }).then(
      () => null,
      (e) => e as RaceFirstError,
    );
    await vi.advanceTimersByTimeAsync(1_000);
    const err = await race;

    expect(err).toBeInstanceOf(RaceFirstError);
    expect(err!.kind).toBe('short-circuit');
    expect(err!.endpoint).toEqual(LAN);
  });

  it('lets another endpoint win after a refusal', async () => {
    const candidates: RaceCandidate<string>[] = [
      {
        endpoint: LAN,
        run: () => Promise.reject(Object.assign(new Error('lan'), { kind: 'needs-auth' })),
      },
      { endpoint: WAN, run: () => new Promise((resolve) => setTimeout(() => resolve('wan'), 50)) },
    ];

    const race = raceFirst(candidates, {
      prefer: (endpoint) => endpoint === LAN,
      shortCircuit: (e) => (e as { kind?: string }).kind === 'needs-auth',
    });
    await vi.advanceTimersByTimeAsync(50);

    expect(await race).toEqual({ endpoint: WAN, value: 'wan' });
  });

  it('reports the refusal at once when every other endpoint failed', async () => {
    const candidates: RaceCandidate<string>[] = [
      {
        endpoint: LAN,
        run: () => Promise.reject(Object.assign(new Error('lan'), { kind: 'needs-auth' })),
      },
      { endpoint: WAN, run: () => Promise.reject(new Error('wan')) },
    ];
    await expect(raceFirst(candidates, { shortCircuit: (e) => (e as { kind?: string }).kind === 'needs-auth' })).rejects.toMatchObject({
      kind: 'short-circuit',
      endpoint: LAN,
    });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('rejects with aborted when parent signal fires before any candidate settles', async () => {
    const ctrl = new AbortController();
    const candidates: RaceCandidate<string>[] = [
      { endpoint: LAN, run: () => new Promise<string>(() => {}) },
      { endpoint: WAN, run: () => new Promise<string>(() => {}) },
    ];

    const racePromise = raceFirst(candidates, { parentSignal: ctrl.signal });
    ctrl.abort();
    await expect(racePromise).rejects.toMatchObject({ name: 'RaceFirstError', kind: 'aborted' });
  });

  it('rejects immediately if parent signal is already aborted', async () => {
    const ctrl = new AbortController();
    ctrl.abort();
    const candidates: RaceCandidate<string>[] = [{ endpoint: LAN, run: () => Promise.resolve('x') }];
    await expect(raceFirst(candidates, { parentSignal: ctrl.signal })).rejects.toMatchObject({ kind: 'aborted' });
  });

  it('rejects all-failed when candidates list is empty', async () => {
    await expect(raceFirst([])).rejects.toMatchObject({ kind: 'all-failed' });
  });
});

describe('raceFirst — per-mode timeout', () => {
  it('aborts a LAN candidate after the LAN timeout (default 2s) without rejecting other candidates', async () => {
    const wanResolve = deferred<string>();
    let lanAborted = false;
    const candidates: RaceCandidate<string>[] = [
      {
        endpoint: LAN,
        run: (signal) => {
          return new Promise<string>((_, rej) => {
            signal.addEventListener('abort', () => {
              lanAborted = true;
              rej(new Error('timed-out'));
            });
          });
        },
      },
      { endpoint: WAN, run: () => wanResolve.promise },
    ];

    const racePromise = raceFirst(candidates);
    await vi.advanceTimersByTimeAsync(2_001);
    expect(lanAborted).toBe(true);

    wanResolve.resolve('wan-win');
    await expect(racePromise).resolves.toEqual({ endpoint: WAN, value: 'wan-win' });
  });

  it('honors custom timeoutByMode override', async () => {
    let lanAborted = false;
    const candidates: RaceCandidate<string>[] = [
      {
        endpoint: LAN,
        run: (signal) =>
          new Promise<string>((_, rej) =>
            signal.addEventListener('abort', () => {
              lanAborted = true;
              rej(new Error('to'));
            }),
          ),
      },
    ];

    const racePromise = raceFirst(candidates, { timeoutByMode: () => 500 });
    const assertion = expect(racePromise).rejects.toMatchObject({ kind: 'all-failed' });
    await vi.advanceTimersByTimeAsync(501);
    expect(lanAborted).toBe(true);
    await assertion;
  });
});

describe('raceFirst — abort reasons + informative pick', () => {
  it('losers aborted by a settled race carry reason race-settled', async () => {
    let loserReason: unknown;
    const candidates: RaceCandidate<string>[] = [
      {
        endpoint: LAN,
        run: (signal) =>
          new Promise<string>((_, rej) =>
            signal.addEventListener('abort', () => {
              loserReason = (signal as AbortSignal & { reason?: unknown }).reason;
              rej(new Error('aborted'));
            }),
          ),
      },
      { endpoint: WAN, run: () => Promise.resolve('win') },
    ];

    await raceFirst(candidates);
    await Promise.resolve();
    expect(loserReason).toBe('race-settled');
  });

  it('timer-fired aborts carry reason race-timeout', async () => {
    let reason: unknown;
    const candidates: RaceCandidate<string>[] = [
      {
        endpoint: LAN,
        run: (signal) =>
          new Promise<string>((_, rej) =>
            signal.addEventListener('abort', () => {
              reason = (signal as AbortSignal & { reason?: unknown }).reason;
              rej(new Error('to'));
            }),
          ),
      },
    ];

    const racePromise = raceFirst(candidates, { timeoutByMode: () => 100 });
    const assertion = expect(racePromise).rejects.toMatchObject({ kind: 'all-failed' });
    await vi.advanceTimersByTimeAsync(101);
    expect(reason).toBe('race-timeout');
    await assertion;
  });

  it('informative option picks the preferred representative cause on all-failed', async () => {
    const noise = Object.assign(new Error('request canceled'), { kind: 'aborted' });
    const candidates: RaceCandidate<string>[] = [
      { endpoint: LAN, run: () => Promise.reject(noise) },
      { endpoint: WAN, run: () => Promise.reject(new Error('server down')) },
    ];

    const err = await raceFirst(candidates, {
      informative: (cause) => (cause as { kind?: string }).kind !== 'aborted',
    }).then(
      () => null,
      (e) => e as RaceFirstError,
    );

    expect(err!.kind).toBe('all-failed');
    expect((err!.cause as Error).message).toBe('server down');
    expect(err!.endpoint).toEqual(WAN);
  });

  it('falls back to the first usable error when nothing is informative', async () => {
    const noiseA = Object.assign(new Error('canceled-a'), { kind: 'aborted' });
    const noiseB = Object.assign(new Error('canceled-b'), { kind: 'aborted' });
    const candidates: RaceCandidate<string>[] = [
      { endpoint: LAN, run: () => Promise.reject(noiseA) },
      { endpoint: WAN, run: () => Promise.reject(noiseB) },
    ];

    const err = await raceFirst(candidates, {
      informative: (cause) => (cause as { kind?: string }).kind !== 'aborted',
    }).then(
      () => null,
      (e) => e as RaceFirstError,
    );

    expect(err!.kind).toBe('all-failed');
    expect((err!.cause as Error).message).toBe('canceled-a');
  });
});

describe('raceFirst — LAN preference', () => {
  const LAN_EP: Endpoint = { url: 'https://lan.local', mode: 'direct-lan' };
  const WAN_EP: Endpoint = { url: 'https://wan.example', mode: 'direct-wan' };

  function candidate(endpoint: Endpoint, result: 'ok' | 'fail', delayMs: number): RaceCandidate<string> {
    return {
      endpoint,
      run: (signal) =>
        new Promise((resolve, reject) => {
          const t = setTimeout(() => (result === 'ok' ? resolve(endpoint.url) : reject(new Error('nope'))), delayMs);
          signal.addEventListener('abort', () => {
            clearTimeout(t);
            reject(new Error('aborted'));
          });
        }),
    };
  }

  const prefer = (ep: Endpoint): boolean => ep.mode === 'direct-lan';

  it('holds a WAN success while LAN is pending and commits LAN when it succeeds within grace', async () => {
    vi.useFakeTimers();
    try {
      const p = raceFirst([candidate(WAN_EP, 'ok', 10), candidate(LAN_EP, 'ok', 100)], { prefer, preferGraceMs: 400 });
      await vi.advanceTimersByTimeAsync(150);
      const result = await p;
      expect(result.endpoint).toBe(LAN_EP);
    } finally {
      vi.useRealTimers();
    }
  });

  it('commits the held WAN success when the grace window expires', async () => {
    vi.useFakeTimers();
    try {
      const p = raceFirst([candidate(WAN_EP, 'ok', 10), candidate(LAN_EP, 'ok', 1_500)], { prefer, preferGraceMs: 400 });
      await vi.advanceTimersByTimeAsync(450);
      const result = await p;
      expect(result.endpoint).toBe(WAN_EP);
    } finally {
      vi.useRealTimers();
    }
  });

  it('commits the held WAN success immediately once every LAN candidate failed', async () => {
    vi.useFakeTimers();
    try {
      const p = raceFirst([candidate(WAN_EP, 'ok', 10), candidate(LAN_EP, 'fail', 30)], { prefer, preferGraceMs: 5_000 });
      await vi.advanceTimersByTimeAsync(50);
      const result = await p;
      expect(result.endpoint).toBe(WAN_EP);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a preferred success commits immediately without grace', async () => {
    vi.useFakeTimers();
    try {
      const p = raceFirst([candidate(WAN_EP, 'ok', 100), candidate(LAN_EP, 'ok', 10)], { prefer, preferGraceMs: 400 });
      await vi.advanceTimersByTimeAsync(20);
      const result = await p;
      expect(result.endpoint).toBe(LAN_EP);
    } finally {
      vi.useRealTimers();
    }
  });

  it('without preferred candidates a WAN success commits immediately', async () => {
    vi.useFakeTimers();
    try {
      const p = raceFirst([candidate(WAN_EP, 'ok', 10)], { prefer, preferGraceMs: 5_000 });
      await vi.advanceTimersByTimeAsync(20);
      const result = await p;
      expect(result.endpoint).toBe(WAN_EP);
    } finally {
      vi.useRealTimers();
    }
  });
});
