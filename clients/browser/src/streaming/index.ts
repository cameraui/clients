export { createActivityMode } from './activityMode.js';
export { setAudioSessionUse } from './audioSession.js';
export { STREAM_CONFIG } from './config.js';

export { createStreamConnection, StreamConnection } from './streamConnection.js';
export { createStreamManager, restartConnectedStreams, streamManager } from './streamManager.js';

export type { ActivityMode, ActivityModeConfig, CameraActivityMode } from './activityMode.js';
export type { AcquireOptions, CachedStreamEntry, StreamManagerConfig } from './streamManager.js';
export type { ActiveStreamingMode, CodecCompatibility, ReactiveStream, StreamConnectionPath, StreamOptions, StreamStatus, VideoStreamingMode } from './types.js';
