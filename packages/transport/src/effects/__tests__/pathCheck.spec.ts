import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createKernel } from '../../core/kernel.js';
import { FakeTransport } from '../../testing/fakeTransport.js';
import { createPathCheck } from '../pathCheck.js';

import type { Endpoint, Tokens, TransportStatus } from '../../core/types.js';

const LAN: Endpoint = { url: 'https://lan.local', mode: 'direct-lan' };
const TOKENS: Tokens = { access: 'at' };

class SilentTransport extends FakeTransport {
  answer: () => void = () => {};

  pathHolds: (() => boolean) | undefined;

  override ensureAlive(giveUp?: Promise<unknown>, pathHolds?: () => boolean): Promise<TransportStatus> {
    this.ensureAliveCalls++;
    this.pathHolds = pathHolds;
    return new Promise((resolve) => {
      this.answer = () => resolve(this.health());
      giveUp?.then(() => this.emitDown('given up'));
    });
  }
}

async function setup(dial: () => Promise<unknown> = () => new Promise(() => {})) {
  const kernel = createKernel({ context: { now: () => Date.now() }, initial: { kind: 'online', instanceId: 'a', target: { endpoint: LAN, tokens: TOKENS } } });
  const nats = new SilentTransport({ spec: { id: 'nats', kind: 'persistent', phaseGating: true } });
  const socketio = new SilentTransport({ spec: { id: 'socketio', kind: 'persistent', phaseGating: true } });
  for (const transport of [nats, socketio]) await transport.apply({ endpoint: LAN, tokens: TOKENS });
  const onSilent = vi.fn();
  const dialed = vi.fn((_url: string, _signal: AbortSignal) => dial());
  const check = createPathCheck({ kernel, transports: [nats, socketio], dial: dialed, onSilent });
  return { nats, socketio, onSilent, dialed, check };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('createPathCheck', () => {
  it('costs nothing beyond the ping when a channel answers in time', async () => {
    const { nats, onSilent, dialed, check } = await setup();

    const verdict = check.run();
    nats.answer();
    await expect(verdict).resolves.toBe('alive');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(onSilent).not.toHaveBeenCalled();
    expect(dialed).not.toHaveBeenCalled();
  });

  it('gives the channels up when a fresh connection opens and they stay silent', async () => {
    const { nats, socketio, onSilent, dialed, check } = await setup(async () => {});

    const verdict = check.run();
    await vi.advanceTimersByTimeAsync(300);
    expect(onSilent).toHaveBeenCalledTimes(1);
    expect(dialed).toHaveBeenCalledWith(LAN.url, expect.any(AbortSignal));
    expect(nats.health().up).toBe(true);
    await expect(check.holds()).resolves.toBe(true);

    await vi.advanceTimersByTimeAsync(500);
    await expect(verdict).resolves.toBe('reachable');
    expect(nats.health().up).toBe(false);
    expect(socketio.health().up).toBe(false);
  });

  it('keeps the channels when one answers shortly after the fresh connection', async () => {
    const { nats, socketio, check } = await setup(async () => {});

    const verdict = check.run();
    await vi.advanceTimersByTimeAsync(700);
    nats.answer();
    await expect(verdict).resolves.toBe('alive');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(nats.health().up).toBe(true);
    expect(socketio.health().up).toBe(true);
  });

  it('tells a slow channel in a routine check that another one answered', async () => {
    const { nats, socketio, check } = await setup();

    const verdict = check.run(true);
    expect(nats.pathHolds?.()).toBe(false);
    socketio.answer();
    await verdict;
    expect(nats.pathHolds?.()).toBe(true);

    check.run();
    expect(nats.pathHolds).toBeUndefined();
  });

  it('doubts the path after a second in which nothing answers', async () => {
    const { check } = await setup();

    check.run();
    const holds = check.holds();
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(holds).resolves.toBe(false);
  });

  it('calls the path lost once every channel went down', async () => {
    const { nats, socketio, check } = await setup();

    const verdict = check.run();
    nats.emitDown('gone');
    socketio.emitDown('gone');
    await expect(verdict).resolves.toBe('lost');
    expect(check.holds()).toBeNull();
  });

  it('has nothing to prove when every channel was down before', async () => {
    const { nats, socketio, onSilent, check } = await setup();
    nats.emitDown('gone');
    socketio.emitDown('gone');

    await expect(check.run()).resolves.toBe('down');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(onSilent).not.toHaveBeenCalled();
  });

  it('shares a running check', async () => {
    const { nats, check } = await setup();

    const first = check.run();
    expect(check.run()).toBe(first);
    nats.answer();
    await first;
    expect(nats.ensureAliveCalls).toBe(1);
  });
});
