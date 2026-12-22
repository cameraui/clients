import { STREAM_CONFIG } from './config.js';
import { relayFirstAddress } from './relayFirst.js';
import { createWebRTCHandler, processWebRTCMessage } from './webrtc.js';

import type { WsTransport } from '@camera.ui/transport/transports/ws';
import type { Go2RTCMessage, WebRTCMessage } from './types.js';

export type LiveViewAddressKind = 'local' | 'ipv6' | 'public' | 'relay';
export type LiveViewVerdict = 'ok' | 'tcp_only' | 'no_signaling' | 'no_source' | 'no_codec' | 'no_route' | 'no_data' | 'no_picture';

export interface LiveViewTestResult {
  verdict: LiveViewVerdict;
  viewer: LiveViewAddressKind[];
  server: LiveViewAddressKind[];
  route?: LiveViewAddressKind;
  protocol?: 'udp' | 'tcp';
  codec?: string;
  connectMs?: number;
  pictureMs?: number;
  lossPercent?: number;
}

export interface LiveViewStats {
  route?: LiveViewAddressKind;
  protocol?: 'udp' | 'tcp';
  codec?: string;
  packets: number;
  lost: number;
  frames: number;
}

export interface LiveViewTestOptions {
  wsTransport: WsTransport;
  iceServers?: RTCIceServer[];
  sourceName: string;
}

interface Session {
  connected?: MediaStream;
  failure?: LiveViewVerdict;
}

const PICTURE_TIMEOUT_MS = 10_000;
const MEASURE_MS = 3_000;
const POLL_MS = 200;
const PRIVATE_ADDRESS = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|127\.|f[cd]|fe80:|::1$)|\.local$/i;

export async function testLiveView({ wsTransport, iceServers, sourceName }: LiveViewTestOptions): Promise<LiveViewTestResult> {
  const abort = new AbortController();
  const viewer = new Set<LiveViewAddressKind>();
  const server = new Set<LiveViewAddressKind>();
  const session: Session = {};
  const startedAt = performance.now();
  const result = (verdict: LiveViewVerdict, more: Partial<LiveViewTestResult> = {}): LiveViewTestResult => ({
    verdict,
    viewer: [...viewer],
    server: [...server],
    ...more,
  });

  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;

  const ws = wsTransport.open({ path: '/api/go2rtc', query: { src: sourceName }, binaryType: 'arraybuffer' });
  const send = (message: object): void => {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message));
  };

  const handler = createWebRTCHandler({
    mode: 'webrtc',
    iceServers,
    relayFirst: relayFirstAddress(iceServers),
    signal: abort.signal,
    onConnected: (stream) => {
      session.connected = stream;
    },
    onReconnected: () => {},
    onDisconnected: () => {},
    onFailed: () => {
      session.failure ??= 'no_route';
    },
    onCandidate: (candidate) => {
      viewer.add(addressKind(candidate));
      send({ type: 'webrtc/candidate', value: candidate });
    },
    onPath: () => {},
  });

  ws.on('error', () => {});
  ws.on('message', (event) => {
    const message = parseMessage(event.data);
    if (!message) return;
    if (message.type === 'error') {
      session.failure ??= offerFailure(message.value);
      return;
    }
    if (message.type !== 'webrtc/answer' && message.type !== 'webrtc/candidate') return;
    for (const candidate of candidatesOf(message)) server.add(addressKind(candidate));
    processWebRTCMessage(handler, message).catch(() => {});
  });

  try {
    if (!(await until(() => ws.readyState === WebSocket.OPEN, STREAM_CONFIG.WEBRTC.WS_CONNECT_TIMEOUT))) return result('no_signaling');

    const offer = await handler.createOffer();
    if (!offer) return result('no_signaling');
    send({ type: 'webrtc/offer', value: offer });

    await until(() => session.connected !== undefined || session.failure !== undefined, STREAM_CONFIG.WEBRTC.CONNECT_TIMEOUT);
    if (!session.connected || !handler.pc) return result(session.failure ?? 'no_route');

    const connectMs = Math.round(performance.now() - startedAt);
    if (!session.connected.getVideoTracks().length) return result('no_codec', { connectMs });

    video.srcObject = session.connected;
    video.play().catch(() => {});

    const pc = handler.pc;
    let stats = readStats(await pc.getStats());
    await until(async () => {
      stats = readStats(await pc.getStats());
      return stats.frames > 0;
    }, PICTURE_TIMEOUT_MS);
    const pictureMs = stats.frames > 0 ? Math.round(performance.now() - startedAt) : undefined;
    if (pictureMs !== undefined) {
      await wait(MEASURE_MS);
      stats = readStats(await pc.getStats());
    }

    return result(verdictOf(stats, pictureMs !== undefined), {
      connectMs,
      pictureMs,
      route: stats.route,
      protocol: stats.protocol,
      codec: stats.codec,
      lossPercent: stats.packets ? Math.round((stats.lost / (stats.packets + stats.lost)) * 1000) / 10 : undefined,
    });
  } finally {
    video.srcObject = null;
    abort.abort();
    ws.dispose();
  }
}

export function addressKind(candidate: string): LiveViewAddressKind {
  const fields = candidate.replace(/^a=/, '').split(' ');
  const type = fields[fields.indexOf('typ') + 1];
  if (type === 'relay') return 'relay';
  return kindOf(fields[4]);
}

export function offerFailure(message: string): LiveViewVerdict {
  return message.includes('codecs not matched') ? 'no_codec' : 'no_source';
}

export function verdictOf(stats: LiveViewStats, picture: boolean): LiveViewVerdict {
  if (picture) return stats.protocol === 'tcp' ? 'tcp_only' : 'ok';
  return stats.packets > 0 ? 'no_picture' : 'no_data';
}

export function readStats(report: Pick<RTCStatsReport, 'forEach'>): LiveViewStats {
  const entries = new Map<string, any>();
  report.forEach((entry: any) => entries.set(entry.id, entry));
  const all = [...entries.values()];

  const video = all.find((entry) => entry.type === 'inbound-rtp' && entry.kind === 'video');
  const transport = all.find((entry) => entry.type === 'transport' && entry.selectedCandidatePairId);
  const pair = entries.get(transport?.selectedCandidatePairId) ?? all.find((entry) => entry.type === 'candidate-pair' && entry.selected);
  const local = entries.get(pair?.localCandidateId);
  const remote = entries.get(pair?.remoteCandidateId);

  return {
    route: local && remote ? routeOf(local, remote) : undefined,
    protocol: local?.protocol,
    codec: entries.get(video?.codecId)?.mimeType?.replace(/^video\//i, ''),
    packets: video?.packetsReceived ?? 0,
    lost: Math.max(0, video?.packetsLost ?? 0),
    frames: video?.framesDecoded ?? 0,
  };
}

function kindOf(address: string): LiveViewAddressKind {
  if (PRIVATE_ADDRESS.test(address)) return 'local';
  // a global IPv6 address is the same at home and outside
  return address.includes(':') ? 'ipv6' : 'public';
}

function routeOf(local: any, remote: any): LiveViewAddressKind | undefined {
  if (local.candidateType === 'relay' || remote.candidateType === 'relay') return 'relay';
  const address = remote.address ?? remote.ip;
  // Safari keeps the address of host candidates to itself
  return address ? kindOf(address) : undefined;
}

function candidatesOf(message: WebRTCMessage): string[] {
  const value = message.value ?? '';
  if (message.type === 'webrtc/candidate') return value ? [value] : [];
  return value.split(/\r?\n/).filter((line) => line.startsWith('a=candidate:'));
}

function parseMessage(data: unknown): Go2RTCMessage | undefined {
  if (typeof data !== 'string') return undefined;
  try {
    return JSON.parse(data);
  } catch {
    return undefined;
  }
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function until(done: () => boolean | Promise<boolean>, timeoutMs: number): Promise<boolean> {
  const giveUpAt = performance.now() + timeoutMs;
  while (!(await done())) {
    if (performance.now() > giveUpAt) return false;
    await wait(POLL_MS);
  }
  return true;
}
