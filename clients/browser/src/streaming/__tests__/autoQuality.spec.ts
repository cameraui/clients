import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { StreamingRole } from '@camera.ui/sdk';

const ROLES: StreamingRole[] = ['high-resolution', 'mid-resolution', 'low-resolution'];

let module: typeof import('../autoQuality.js');

function viewer({ carries = ROLES[0], roles = ROLES, path = 'https://home' }: { carries?: StreamingRole; roles?: StreamingRole[]; path?: string } = {}) {
  const state = { role: module.startingRole(path), carries, path, measurable: true, canSwitch: true, silent: false, changes: [] as StreamingRole[], tests: 0 };
  const fits = (role: StreamingRole) => ROLES.indexOf(role) >= ROLES.indexOf(state.carries);
  const next = (step: number) => roles[roles.indexOf(state.role) + step];
  const quality = new module.AutoQuality({
    path: () => state.path,
    canSwitch: () => state.canSwitch,
    overloaded: async () => (state.measurable ? !fits(state.role) : undefined),
    lower: () => next(1),
    higher: () => next(-1),
    test: async (role, signal) => {
      state.tests++;
      await new Promise((resolve) => setTimeout(resolve, 6000));
      if (signal.aborted) return undefined;
      return state.silent ? undefined : fits(role);
    },
    change: (role) => {
      state.role = role;
      state.changes.push(role);
    },
  });
  quality.start();
  return { state, quality };
}

const pass = (seconds: number) => vi.advanceTimersByTimeAsync(seconds * 1000);

beforeEach(async () => {
  vi.useFakeTimers();
  vi.resetModules();
  module = await import('../autoQuality.js');
});

afterEach(() => {
  vi.useRealTimers();
});

describe('auto quality', () => {
  it('stays on high while the way carries it, without a single test', async () => {
    const { state } = viewer();
    await pass(600);
    expect(state.changes).toEqual([]);
    expect(state.tests).toBe(0);
  });

  it('goes down step by step until the way carries it', async () => {
    const { state } = viewer({ carries: 'low-resolution' });
    await pass(4);
    expect(state.changes).toEqual(['mid-resolution']);
    await pass(4);
    expect(state.changes).toEqual(['mid-resolution', 'low-resolution']);
  });

  it('has nowhere to go below the last source', async () => {
    const { state } = viewer({ carries: 'low-resolution', roles: ['high-resolution'] });
    await pass(60);
    expect(state.changes).toEqual([]);
  });

  it('takes a short dip as one', async () => {
    const { state } = viewer();
    await pass(10);
    state.carries = 'mid-resolution';
    await pass(2);
    state.carries = 'high-resolution';
    await pass(30);
    expect(state.changes).toEqual([]);
  });

  it('comes back a minute after the way is free again', async () => {
    const { state } = viewer({ carries: 'mid-resolution' });
    await pass(10);
    state.carries = 'high-resolution';
    await pass(50);
    expect(state.changes).toEqual(['mid-resolution']);
    await pass(20);
    expect(state.changes).toEqual(['mid-resolution', 'high-resolution']);
  });

  it('asks less and less often while the way stays slow, and never switches for it', async () => {
    const { state } = viewer({ carries: 'mid-resolution' });
    await pass(3600);
    expect(state.changes).toEqual(['mid-resolution']);
    expect(state.tests).toBeGreaterThanOrEqual(5);
    expect(state.tests).toBeLessThanOrEqual(6);
  });

  it('leaves a longer pause after a raise that did not hold', async () => {
    const { state } = viewer({ carries: 'mid-resolution' });
    await pass(10);
    state.carries = 'high-resolution';
    await pass(65);
    expect(state.role).toBe('high-resolution');
    state.carries = 'mid-resolution';
    await pass(5);
    expect(state.role).toBe('mid-resolution');
    state.carries = 'high-resolution';
    await pass(100);
    expect(state.role).toBe('mid-resolution');
    await pass(30);
    expect(state.role).toBe('high-resolution');
  });

  it('keeps still while it may not switch and starts afresh after that', async () => {
    const { state } = viewer({ carries: 'mid-resolution' });
    state.canSwitch = false;
    await pass(30);
    expect(state.changes).toEqual([]);
    state.canSwitch = true;
    await pass(2);
    expect(state.changes).toEqual([]);
    await pass(3);
    expect(state.changes).toEqual(['mid-resolution']);
  });

  it('leaves a higher source alone that gives nothing, without holding the others up', async () => {
    const first = viewer({ carries: 'mid-resolution' });
    await pass(5);
    first.state.carries = 'high-resolution';
    first.state.silent = true;
    await pass(400);
    expect(first.state.tests).toBe(1);

    const second = viewer({ carries: 'high-resolution' });
    expect(second.state.role).toBe('mid-resolution');
    await pass(20);
    expect(second.state.role).toBe('high-resolution');
  });

  it('starts the next stream where the last one ended, on another path at the top', async () => {
    const first = viewer({ carries: 'low-resolution' });
    await pass(10);
    first.quality.stop();
    expect(module.startingRole('https://home')).toBe('low-resolution');
    expect(module.startingRole('https://away')).toBe('high-resolution');
  });

  it('forgets what it learned after a while', async () => {
    const { quality } = viewer({ carries: 'low-resolution' });
    await pass(10);
    quality.stop();
    await pass(11 * 60);
    expect(module.startingRole('https://home')).toBe('high-resolution');
  });

  it('tests one stream at a time', async () => {
    const tiles = [viewer({ carries: 'mid-resolution' }), viewer({ carries: 'mid-resolution' }), viewer({ carries: 'mid-resolution' })];
    await pass(10);
    for (const { state } of tiles) state.carries = 'high-resolution';
    await pass(58);
    expect(tiles.reduce((sum, { state }) => sum + state.tests, 0)).toBe(1);
    await pass(60);
    expect(tiles.map(({ state }) => state.role)).toEqual(['high-resolution', 'high-resolution', 'high-resolution']);
  });

  it('sends only the raised stream back when the way is full again', async () => {
    const tiles = [viewer({ carries: 'mid-resolution' }), viewer({ carries: 'mid-resolution' })];
    await pass(10);
    for (const { state } of tiles) state.carries = 'high-resolution';
    while (tiles.every(({ state }) => state.role === 'mid-resolution')) await pass(1);
    const raised = tiles.find(({ state }) => state.role === 'high-resolution')!;
    const other = tiles.find((tile) => tile !== raised)!;

    // the way is full for both of them until the raised one steps back
    raised.state.carries = 'mid-resolution';
    other.state.carries = 'low-resolution';
    while (raised.state.role === 'high-resolution') await pass(1);
    other.state.carries = 'mid-resolution';
    await pass(10);
    expect(tiles.map(({ state }) => state.role)).toEqual(['mid-resolution', 'mid-resolution']);
  });

  it('looks again soon after another stream ended', async () => {
    const wall = [viewer({ carries: 'mid-resolution' }), viewer({ carries: 'mid-resolution' })];
    await pass(10);
    wall[1].quality.stop();
    wall[0].state.carries = 'high-resolution';
    await pass(15);
    expect(wall[0].state.role).toBe('high-resolution');
  });
});
