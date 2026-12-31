import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { testLink } from '../linkTest.js';
import { FakeWsTransport, installMediaGlobals, restoreMediaGlobals, settle, videoFrame } from './fakes.js';

import type { WsTransport } from '@camera.ui/transport/transports/ws';

beforeEach(() => {
  installMediaGlobals();
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  restoreMediaGlobals();
});

describe('link test', () => {
  function start() {
    const ws = new FakeWsTransport();
    const abort = new AbortController();
    const outcome = { value: 'pending' as boolean | undefined | 'pending' };
    testLink({ wsTransport: ws as unknown as WsTransport, sourceName: 'Garage_high', mode: 'mse', signal: abort.signal }).then((value) => (outcome.value = value));
    const socket = ws.handles[0];
    socket.serverOpen();
    async function pass(seconds: number, { answers = true, media = true } = {}): Promise<void> {
      for (let i = 0; i < seconds * 4 && outcome.value === 'pending'; i++) {
        if (answers) socket.serverText({ type: 'pong' });
        if (media) socket.serverBinary(videoFrame(i, 2));
        await vi.advanceTimersByTimeAsync(250);
      }
      await settle();
    }
    return { socket, abort, outcome, pass };
  }

  it('passes once the higher source ran freely for a while', async () => {
    const { socket, outcome, pass } = start();
    expect(socket.spec.query).toEqual({ src: 'Garage_high', gop: '0' });
    await pass(5);
    expect(outcome.value).toBe('pending');
    await pass(2);
    expect(outcome.value).toBe(true);
    expect(socket.disposed).toBe(true);
  });

  it('ends with the first sign of a full way', async () => {
    const { socket, outcome, pass } = start();
    await pass(2);
    await pass(2, { answers: false });
    expect(outcome.value).toBe(false);
    expect(socket.disposed).toBe(true);
  });

  it('has no opinion on a source that gives nothing', async () => {
    const { outcome, pass } = start();
    await pass(21, { media: false });
    expect(outcome.value).toBeUndefined();
  });

  it('ends at once when what plays needs the way', async () => {
    const { socket, abort, outcome, pass } = start();
    await pass(1);
    abort.abort();
    await pass(1);
    expect(outcome.value).toBeUndefined();
    expect(socket.disposed).toBe(true);
  });
});
