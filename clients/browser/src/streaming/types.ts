import type { CameraSource, ProbeStream, StreamingRole, StreamingSource } from '@camera.ui/sdk';
import type { MaybeRefOrGetter, Ref } from 'vue';
import type { ReactiveCameraDevice } from '../types.js';

export type VideoStreamingMode = 'webrtc' | 'webrtc/tcp' | 'mse' | 'auto';

export type ActiveStreamingMode = Exclude<VideoStreamingMode, 'auto'> | 'mjpeg';

export type StreamStatus = 'idle' | 'connecting' | 'connected' | 'reconnecting' | 'error' | 'unsupported' | 'closed';

export type StreamDegradeReason = 'codec' | 'connection';

export type StreamConnectionPath = 'direct' | 'relay' | 'tunnel';

export interface StreamState {
  status: StreamStatus;
  activeMode: ActiveStreamingMode;
  requestedMode: VideoStreamingMode;
  activeResolution: StreamingRole;
  requestedResolution: StreamingSource;
  source: CameraSource | undefined;
  hasVideo: boolean;
  hasAudio: boolean;
  hasBackchannel: boolean;
  isPlaying: boolean;
  error: Error | undefined;
}

export interface ReactiveStream {
  readonly status: Ref<StreamStatus>;
  readonly activeMode: Ref<ActiveStreamingMode>;
  readonly requestedMode: Ref<VideoStreamingMode>;
  readonly activeResolution: Ref<StreamingRole>;
  readonly requestedResolution: Ref<StreamingSource>;
  readonly degradedFrom: Ref<StreamingRole | null>;
  readonly degradeReason: Ref<StreamDegradeReason | null>;
  readonly source: Ref<CameraSource | undefined>;
  readonly hasVideo: Ref<boolean>;
  readonly hasAudio: Ref<boolean>;
  readonly hasBackchannel: Ref<boolean>;
  readonly hasMicrophone?: Readonly<Ref<boolean>>;
  readonly isPlaying: Ref<boolean>;
  readonly adjusting?: Readonly<Ref<boolean>>;
  readonly stalled?: Ref<boolean>;
  readonly connectionPath?: Readonly<Ref<StreamConnectionPath | undefined>>;
  readonly webrtcUnreachable?: Readonly<Ref<boolean>>;
  readonly error: Ref<Error | undefined>;
  readonly probeInfo: Ref<ProbeStream | undefined>;
  readonly muted: Ref<boolean>;
  readonly paused: Ref<boolean>;
  readonly nativeWidth: Ref<number>;
  readonly nativeHeight: Ref<number>;

  start: () => Promise<void>;
  stop: () => void;
  restart: () => Promise<void>;
  restartIfStill?: () => void;
  invalidateProbe: () => void;
  setMode: (mode: VideoStreamingMode) => Promise<void>;
  setResolution: (resolution: StreamingSource) => Promise<void>;
  setMicrophone: (track: MediaStreamTrack | null) => Promise<void>;
  setMuted: (muted: boolean) => void;
  play: () => Promise<void>;
  pause: () => void;
}

export interface StreamOptions {
  camera: MaybeRefOrGetter<ReactiveCameraDevice | undefined>;
  videoElement: MaybeRefOrGetter<HTMLVideoElement | undefined | null>;
  mode?: MaybeRefOrGetter<VideoStreamingMode>;
  resolution?: MaybeRefOrGetter<StreamingSource>;
  autoStart?: boolean;
  manageLifecycle?: boolean;
  wsReconnectTimeout?: number;
  webrtcConnectTimeout?: number;
}

export interface Go2RTCMessageBase {
  type: 'mse' | 'mjpeg' | 'webrtc/candidate' | 'webrtc/answer' | 'webrtc/offer' | 'error' | 'ping' | 'pong';
}

export interface MSEMessage extends Go2RTCMessageBase {
  type: 'mse';
  value: string | ArrayBuffer;
}

export interface MJPEGMessage extends Go2RTCMessageBase {
  type: 'mjpeg';
}

export interface WebRTCAnswerMessage extends Go2RTCMessageBase {
  type: 'webrtc/answer';
  value: string;
}

export interface WebRTCOfferMessage extends Go2RTCMessageBase {
  type: 'webrtc/offer';
  value: string;
}

export interface WebRTCCandidateMessage extends Go2RTCMessageBase {
  type: 'webrtc/candidate';
  value?: string;
}

export type WebRTCMessage = WebRTCAnswerMessage | WebRTCCandidateMessage;

export interface ErrorMessage extends Go2RTCMessageBase {
  type: 'error';
  value: string;
}

export interface PingMessage extends Go2RTCMessageBase {
  type: 'ping' | 'pong';
}

export type Go2RTCMessage = MSEMessage | MJPEGMessage | WebRTCMessage | ErrorMessage | PingMessage;

export type Go2RTCWsMessage = WebRTCOfferMessage | WebRTCCandidateMessage | MSEMessage | MJPEGMessage;

export interface CodecCompatibility {
  compatible: boolean;
  audioCompatible: boolean;
  videoCompatible: boolean;
  incompatibleCodecs: string[];
}
