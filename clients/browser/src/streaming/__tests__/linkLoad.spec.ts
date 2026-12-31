import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createLinkLoad } from '../linkLoad.js';

import type { LinkLoad } from '../linkLoad.js';

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('link load of a socket', () => {
  function socket() {
    const state = { end: 0, pings: 0, open: true };
    const load = createLinkLoad({
      peer: () => undefined,
      video: () => ({ buffered: { length: state.end ? 1 : 0, end: () => state.end } }) as unknown as HTMLVideoElement,
      ping: () => state.open && ++state.pings > 0,
    });
    return { load, state };
  }

  async function second(load: LinkLoad, state: { end: number }, { media = 1, pongAfter = 5 }: { media?: number; pongAfter?: number }): Promise<boolean | undefined> {
    const result = await load.overloaded();
    const answered = pongAfter < 1000;
    if (answered) {
      await vi.advanceTimersByTimeAsync(pongAfter);
      load.notePong();
    }
    await vi.advanceTimersByTimeAsync(answered ? 1000 - pongAfter : 1000);
    if (media > 0) load.noteData();
    state.end += media;
    return result;
  }

  it('is free while media and answers come on time', async () => {
    const { load, state } = socket();
    const seen = [];
    for (let i = 0; i < 6; i++) seen.push(await second(load, state, {}));
    expect(seen.slice(1)).toEqual([false, false, false, false, false]);
    expect(state.pings).toBe(6);
  });

  it('is overloaded once the media falls behind and the answers wait with it', async () => {
    const { load, state } = socket();
    for (let i = 0; i < 3; i++) await second(load, state, {});
    const seen = [];
    for (let i = 0; i < 5; i++) seen.push(await second(load, state, { media: 0.6, pongAfter: 5000 }));
    expect(seen.at(-1)).toBe(true);
  });

  it('gives a queue that empties the time it takes', async () => {
    const { load, state } = socket();
    for (let i = 0; i < 3; i++) await second(load, state, {});
    for (let i = 0; i < 4; i++) await second(load, state, { media: 0.4, pongAfter: 5000 });
    const seen = [];
    for (let i = 0; i < 4; i++) seen.push(await second(load, state, { media: 1.3, pongAfter: 5000 }));
    expect(seen.slice(1)).toEqual([false, false, false]);
  });

  it('does not blame the way for a camera that sends too little', async () => {
    const { load, state } = socket();
    for (let i = 0; i < 3; i++) await second(load, state, {});
    const seen = [];
    for (let i = 0; i < 8; i++) seen.push(await second(load, state, { media: 0.4 }));
    expect(seen).not.toContain(true);
  });

  it('knows nothing during an outage', async () => {
    const { load, state } = socket();
    for (let i = 0; i < 3; i++) await second(load, state, {});
    await second(load, state, { media: 0, pongAfter: 5000 });
    expect(await second(load, state, { media: 0, pongAfter: 5000 })).toBeUndefined();
  });

  it('has no opinion before the socket is open or when the server answers nobody', async () => {
    const { load, state } = socket();
    state.open = false;
    for (let i = 0; i < 5; i++) expect(await second(load, state, { media: 0, pongAfter: 5000 })).toBeUndefined();
    state.open = true;
    for (let i = 0; i < 5; i++) expect(await second(load, state, { media: 0.4, pongAfter: 5000 })).toBeUndefined();
    await second(load, state, {});
    expect(await second(load, state, {})).toBe(false);
  });

  it('measures the answers against the way when it is free, a far server is not a slow one', async () => {
    const { load, state } = socket();
    const seen = [];
    for (let i = 0; i < 6; i++) seen.push(await second(load, state, { pongAfter: 900 }));
    expect(seen).not.toContain(true);
  });
});

describe('link load of a peer', () => {
  function peer() {
    const stats = { packetsReceived: 0, packetsLost: 0, sentAt: 1_000_000, delay: 40, silentMs: 0 };
    const pc = {
      getStats: async () =>
        new Map<string, object>([
          [
            'video',
            {
              type: 'inbound-rtp',
              kind: 'video',
              packetsReceived: stats.packetsReceived,
              packetsLost: stats.packetsLost,
              timestamp: stats.sentAt,
              lastPacketReceivedTimestamp: stats.sentAt - stats.silentMs,
            },
          ],
          ['audio', { type: 'inbound-rtp', kind: 'audio', packetsReceived: 1, packetsLost: 500 }],
          ['report', { type: 'remote-outbound-rtp', kind: 'video', remoteTimestamp: stats.sentAt, timestamp: stats.sentAt + stats.delay }],
        ]),
    } as unknown as RTCPeerConnection;
    const load = createLinkLoad({ peer: () => pc, video: () => undefined, ping: () => true });
    async function second(received: number, lost: number, delay = 40, silentMs = 5): Promise<boolean | undefined> {
      await vi.advanceTimersByTimeAsync(1000);
      stats.packetsReceived += received;
      stats.packetsLost += lost;
      stats.sentAt += 1000;
      stats.delay = delay;
      stats.silentMs = silentMs;
      return load.overloaded();
    }
    return { second };
  }

  it('goes by the lost share of the video', async () => {
    const { second } = peer();
    expect(await second(100, 0)).toBeUndefined();
    expect(await second(100, 1)).toBe(false);
    expect(await second(80, 20)).toBe(true);
    // packets that were repaired later
    expect(await second(120, -20)).toBe(false);
  });

  it('goes by reports that arrive ever later when nothing gets lost', async () => {
    const { second } = peer();
    await second(100, 0);
    expect(await second(100, 0, 300)).toBe(false);
    expect(await second(80, 0, 900)).toBe(true);
    expect(await second(300, 0)).toBe(false);
  });

  it('knows nothing while nothing arrives', async () => {
    const { second } = peer();
    await second(100, 0);
    expect(await second(0, 0)).toBeUndefined();
  });

  it('does not count what an outage took', async () => {
    const { second } = peer();
    await second(100, 0);
    expect(await second(100, 0)).toBe(false);
    for (let i = 0; i < 3; i++) await second(0, 0);
    const seen = [await second(60, 300), await second(120, 20), await second(100, 10), await second(100, 0)];
    expect(seen).toEqual([false, false, false, false]);
  });

  it('does not count what a short gap took, but a way that stays full', async () => {
    const { second } = peer();
    await second(100, 0);
    const gap = [await second(40, 0, 40, 600), await second(60, 90), await second(110, 40)];
    expect(gap).toEqual([false, false, false]);
    expect(await second(60, 40)).toBe(true);
  });

  it('goes by late reports also where a full way arrives in lumps', async () => {
    const { second } = peer();
    await second(100, 0);
    const seen = [await second(20, 0, 900, 400), await second(20, 0, 1800, 350), await second(20, 0, 2700, 400)];
    expect(seen).toEqual([true, true, true]);
  });

  it('takes clocks that run apart over a day for what they are', async () => {
    const { second } = peer();
    await second(100, 0);
    const seen = new Set();
    for (let hour = 1; hour <= 24; hour++) {
      await vi.advanceTimersByTimeAsync(3_600_000);
      seen.add(await second(100, 0, 40 + hour * 360));
    }
    expect([...seen]).toEqual([false]);
  });
});
