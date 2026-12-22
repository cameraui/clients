import { describe, expect, it } from 'vitest';

import { addressKind, offerFailure, readStats, verdictOf } from '../liveViewTest.js';

const candidate = (address: string, type: string) => `candidate:1 1 udp 2130706431 ${address} 2004 typ ${type}`;

function report(entries: Record<string, unknown>[]) {
  return new Map(entries.map((entry) => [entry.id, entry])) as unknown as RTCStatsReport;
}

describe('addressKind', () => {
  it.each([
    ['192.168.1.5', 'host', 'local'],
    ['172.17.0.2', 'host', 'local'],
    ['172.32.0.2', 'host', 'public'],
    ['8a1f.local', 'host', 'local'],
    ['fe80::1', 'host', 'local'],
    ['2003:f6::1', 'host', 'ipv6'],
    ['203.0.113.7', 'host', 'public'],
    ['203.0.113.7', 'srflx', 'public'],
    ['203.0.113.7', 'relay', 'relay'],
  ])('%s %s is %s', (address, type, kind) => {
    expect(addressKind(candidate(address, type))).toBe(kind);
    expect(addressKind(`a=${candidate(address, type)}`)).toBe(kind);
  });
});

describe('verdict', () => {
  const stats = { packets: 10, lost: 0, frames: 5 };

  it('tells the failures apart', () => {
    expect(verdictOf({ ...stats, protocol: 'udp' }, true)).toBe('ok');
    expect(verdictOf({ ...stats, protocol: 'tcp' }, true)).toBe('tcp_only');
    expect(verdictOf({ ...stats, frames: 0 }, false)).toBe('no_picture');
    expect(verdictOf({ packets: 0, lost: 0, frames: 0 }, false)).toBe('no_data');
    expect(offerFailure('webrtc/offer: streams: codecs not matched: video:H265 => video:H264')).toBe('no_codec');
    expect(offerFailure('webrtc/offer: dial tcp: i/o timeout')).toBe('no_source');
  });
});

describe('readStats', () => {
  const video = { id: 'v', type: 'inbound-rtp', kind: 'video', codecId: 'c', packetsReceived: 100, packetsLost: 2, framesDecoded: 30 };
  const codec = { id: 'c', type: 'codec', mimeType: 'video/H264' };
  const local = { id: 'l', type: 'local-candidate', candidateType: 'host', protocol: 'udp' };

  it('reads route, protocol and codec', () => {
    const entries = [
      video,
      codec,
      local,
      { id: 'r', candidateType: 'host', address: '192.168.1.2' },
      { id: 'p', type: 'candidate-pair', localCandidateId: 'l', remoteCandidateId: 'r' },
    ];
    expect(readStats(report([...entries, { id: 't', type: 'transport', selectedCandidatePairId: 'p' }]))).toEqual({
      route: 'local',
      protocol: 'udp',
      codec: 'H264',
      packets: 100,
      lost: 2,
      frames: 30,
    });
  });

  it('leaves the route open when the browser hides the address', () => {
    const entries = [local, { id: 'r', candidateType: 'host' }, { id: 'p', type: 'candidate-pair', selected: true, localCandidateId: 'l', remoteCandidateId: 'r' }];
    expect(readStats(report(entries))).toMatchObject({ route: undefined, protocol: 'udp' });
  });

  it('falls back to the selected flag of Firefox', () => {
    const entries = [
      local,
      { id: 'r', candidateType: 'relay', address: '203.0.113.1' },
      { id: 'p', type: 'candidate-pair', selected: true, localCandidateId: 'l', remoteCandidateId: 'r' },
    ];
    expect(readStats(report(entries))).toMatchObject({ route: 'relay', packets: 0, frames: 0 });
  });
});
