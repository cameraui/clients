import { createLinkLoad } from './linkLoad.js';
import { relayFirstAddress } from './relayFirst.js';
import { filterSupportedCodecs, getMediaSourceConstructor, getSupportedCodecs, sleep } from './utils.js';
import { createWebRTCHandler, processWebRTCMessage } from './webrtc.js';

import type { WsTransport } from '@camera.ui/transport/transports/ws';
import type { ActiveStreamingMode, Go2RTCMessage } from './types.js';
import type { WebRTCHandler } from './webrtc.js';

export interface LinkTestOptions {
  wsTransport: WsTransport;
  iceServers?: RTCIceServer[];
  sourceName: string;
  mode: ActiveStreamingMode;
  signal: AbortSignal;
}

const CHECK_MS = 250;
const CALM_CHECKS = 24;
const GIVE_UP_MS = 20_000;
const LATE_MS = 400;

// true when the way carries this source next to what already plays, undefined when the source left nothing to judge
export async function testLink({ wsTransport, iceServers, sourceName, mode, signal }: LinkTestOptions): Promise<boolean | undefined> {
  const abort = new AbortController();
  // without the pictures since the last keyframe at once, that burst alone would freeze what plays on a slow way
  const ws = wsTransport.open({ path: '/api/go2rtc', query: { src: sourceName, gop: '0' }, binaryType: 'arraybuffer' });
  let peer: WebRTCHandler | undefined;

  function send(message: object): boolean {
    if (ws.readyState !== WebSocket.OPEN) return false;
    ws.send(JSON.stringify(message));
    return true;
  }
  const load = createLinkLoad({
    peer: () => (peer?.isConnected ? peer.pc : undefined),
    video: () => undefined,
    ping: () => send({ type: 'ping' }),
    lateMs: LATE_MS,
  });

  async function request(): Promise<void> {
    if (mode === 'mjpeg') {
      send({ type: 'mjpeg' });
    } else if (mode === 'mse') {
      const mediaSource = getMediaSourceConstructor();
      if (mediaSource) send({ type: 'mse', value: filterSupportedCodecs(getSupportedCodecs(), (type) => mediaSource.isTypeSupported(type)) });
    } else {
      peer = createWebRTCHandler({
        mode,
        iceServers,
        relayFirst: relayFirstAddress(iceServers),
        signal: abort.signal,
        onConnected: () => {},
        onReconnected: () => {},
        onDisconnected: () => {},
        onFailed: () => {},
        onCandidate: (candidate) => send({ type: 'webrtc/candidate', value: candidate }),
        onPath: () => {},
      });
      const offer = await peer.createOffer();
      if (offer) send({ type: 'webrtc/offer', value: offer });
    }
  }

  ws.on('error', () => {});
  ws.on('open', () => {
    load.ask();
    request().catch(() => {});
  });
  ws.on('message', ({ data }) => {
    if (typeof data !== 'string') {
      load.noteData();
      return;
    }
    const message = parseMessage(data);
    if (message?.type === 'pong') load.notePong();
    else if (message?.type === 'ping') send({ type: 'pong' });
    else if (peer && (message?.type === 'webrtc/answer' || message?.type === 'webrtc/candidate')) processWebRTCMessage(peer, message).catch(() => {});
  });

  try {
    let calmChecks = 0;
    for (let waited = 0; waited < GIVE_UP_MS && !signal.aborted; waited += CHECK_MS) {
      await sleep(CHECK_MS);
      if (ws.readyState !== WebSocket.OPEN) continue;
      const overloaded = await load.overloaded();
      // the first sign ends it, what plays shares the way
      if (overloaded) return false;
      if (overloaded === false && ++calmChecks >= CALM_CHECKS) return true;
    }
    return undefined;
  } finally {
    abort.abort();
    peer?.close();
    ws.dispose();
  }
}

function parseMessage(data: string): Go2RTCMessage | undefined {
  try {
    return JSON.parse(data);
  } catch {
    return undefined;
  }
}
