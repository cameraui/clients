export type AudioSessionUse = 'quiet' | 'audible' | 'capture';

type AudioSessionNavigator = Navigator & { audioSession?: { type: string } };

const uses = new Map<object, AudioSessionUse>();

export function setAudioSessionUse(owner: object, use: AudioSessionUse | undefined): void {
  if (use) uses.set(owner, use);
  else uses.delete(owner);

  const session = (globalThis.navigator as AudioSessionNavigator | undefined)?.audioSession;
  const type = audioSessionType();
  if (session && session.type !== type) session.type = type;
}

function audioSessionType(): string {
  const current = new Set(uses.values());
  // the microphone needs the record category WebKit picks on its own
  if (current.has('capture')) return 'auto';
  // iOS keeps web audio silent with the ringer switch off unless the page asks for playback
  if (current.has('audible')) return 'playback';
  // a muted video still takes the audio session from music on iOS, ambient mixes with it
  return current.has('quiet') ? 'ambient' : 'auto';
}
