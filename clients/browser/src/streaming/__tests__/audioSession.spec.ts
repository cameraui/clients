import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { setAudioSessionUse } from '../audioSession.js';

const session = { type: 'auto' };

beforeEach(() => {
  session.type = 'auto';
  vi.stubGlobal('navigator', { audioSession: session });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('audio session', () => {
  it('mixes with other audio while every player is muted', () => {
    const live = {};
    const recording = {};

    setAudioSessionUse(live, 'quiet');
    expect(session.type).toBe('ambient');

    setAudioSessionUse(recording, 'audible');
    expect(session.type).toBe('playback');

    setAudioSessionUse(recording, undefined);
    expect(session.type).toBe('ambient');

    setAudioSessionUse(live, undefined);
    expect(session.type).toBe('auto');
  });

  it('leaves the category to the browser while the microphone is open', () => {
    const live = {};
    const microphone = {};

    setAudioSessionUse(live, 'quiet');
    setAudioSessionUse(microphone, 'capture');
    expect(session.type).toBe('auto');

    setAudioSessionUse(microphone, undefined);
    expect(session.type).toBe('ambient');
    setAudioSessionUse(live, undefined);
  });

  it('does nothing in a browser without the API', () => {
    vi.stubGlobal('navigator', {});
    expect(() => setAudioSessionUse({}, 'quiet')).not.toThrow();
  });
});
