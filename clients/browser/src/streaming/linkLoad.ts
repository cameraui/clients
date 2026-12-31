export interface LinkLoadOptions {
  peer: () => RTCPeerConnection | null | undefined;
  video: () => HTMLVideoElement | null | undefined;
  ping: () => boolean;
  lateMs?: number;
}

export interface LinkLoad {
  ask: () => void;
  noteData: () => void;
  notePong: () => void;
  overloaded: () => Promise<boolean | undefined>;
}

interface PeerCounters {
  received: number;
  lost: number;
}

const LATE_MS = 750;
const BEHIND_S = 0.75;
const CATCHING_UP_S = 0.1;
const LOST_SHARE = 0.05;
const SILENT_MS = 300; // a full way still brings a packet every few milliseconds
const RECOVERY_CHECKS = 3;
const CLOCK_DRIFT = 0.0005; // clocks run apart over hours, a baseline from the start would read as a delay one day

export function createLinkLoad({ peer, video, ping, lateMs = LATE_MS }: LinkLoadOptions): LinkLoad {
  let askedAt: number | undefined;
  let answerMs = 0;
  let leastAnswerMs = Infinity;
  let leastLag = Infinity;
  let lastLag = -Infinity;
  let dataSeen = false;
  let dataArrived = false;
  let socketOverloaded = false;
  let watchedPeer: RTCPeerConnection | undefined;
  let counters: PeerCounters | undefined;
  let leastReportMs = Infinity;
  let recovery = 0;
  let checkedAt = performance.now();

  function ask(): void {
    if (askedAt === undefined && ping()) askedAt = performance.now();
  }

  function noteData(): void {
    dataSeen = true;
    dataArrived = true;
  }

  function notePong(): void {
    if (askedAt === undefined) return;
    answerMs = performance.now() - askedAt;
    leastAnswerMs = Math.min(leastAnswerMs, answerMs);
    askedAt = undefined;
  }

  async function overloaded(): Promise<boolean | undefined> {
    const now = performance.now();
    const driftMs = (now - checkedAt) * CLOCK_DRIFT;
    checkedAt = now;
    leastLag += driftMs / 1000;
    leastReportMs += driftMs;

    const current = peer();
    return current ? readPeer(current) : readSocket();
  }

  // the answer queues behind the media, so a late one means the way to the viewer is full, a stuttering camera leaves it on time
  function readSocket(): boolean | undefined {
    const now = performance.now();
    const waited = Math.max(answerMs, askedAt === undefined ? 0 : now - askedAt);
    const late = waited - leastAnswerMs >= lateMs;
    const arrived = dataArrived;
    dataArrived = false;
    answerMs = 0;
    ask();

    // not open yet, or a server that answers nobody
    if (leastAnswerMs === Infinity) return undefined;

    const buffered = video()?.buffered;
    if (!buffered?.length) return late || (dataSeen ? false : undefined);
    // a large picture takes its time on a full way, silence without that is an outage or a quiet camera
    if (!arrived) return socketOverloaded || undefined;

    const lag = now / 1000 - buffered.end(buffered.length - 1);
    leastLag = Math.min(leastLag, lag);
    const catchingUp = lag < lastLag - CATCHING_UP_S;
    lastLag = lag;
    socketOverloaded = late && !catchingUp && lag - leastLag >= BEHIND_S;
    return socketOverloaded;
  }

  async function readPeer(current: RTCPeerConnection): Promise<boolean | undefined> {
    const now: PeerCounters = { received: 0, lost: 0 };
    let reportMs: number | undefined;
    let silentMs = 0;
    (await current.getStats()).forEach((report) => {
      if (report.type === 'inbound-rtp' && report.kind === 'video') {
        now.received = report.packetsReceived ?? 0;
        now.lost = report.packetsLost ?? 0;
        silentMs = report.timestamp - (report.lastPacketReceivedTimestamp ?? report.timestamp);
      } else if (report.type === 'remote-outbound-rtp' && report.kind === 'video' && report.remoteTimestamp) {
        reportMs = report.timestamp - report.remoteTimestamp;
      }
    });

    const before = watchedPeer === current ? counters : undefined;
    watchedPeer = current;
    counters = now;
    if (!before) {
      leastReportMs = Infinity;
      recovery = 0;
    }

    // the server dates its reports, how much later than the fastest one they arrive is the queue on the way
    let late = false;
    if (reportMs !== undefined) {
      leastReportMs = Math.min(leastReportMs, reportMs);
      late = reportMs - leastReportMs >= lateMs;
    }
    if (!before) return undefined;

    const received = now.received - before.received;
    // a repaired packet takes its loss back
    const lost = Math.max(0, now.lost - before.lost);
    const silent = received <= 0 && lost === 0;
    if (now.received > 0 && (silent || silentMs >= SILENT_MS)) recovery = RECOVERY_CHECKS;
    if (silent) return undefined;
    // the server sends again what an outage took, for a moment that looks like a full way
    const recovering = recovery > 0;
    if (recovering) recovery--;
    return late || (!recovering && lost / (received + lost) >= LOST_SHARE);
  }

  return { ask, noteData, notePong, overloaded };
}
