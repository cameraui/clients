import { createSourceName } from '../server/index.js';
import { testLiveView } from '../streaming/index.js';
import { useCameraUi } from './useCameraUi.js';

import type { LiveViewTestResult } from '../streaming/index.js';

export interface UseLiveViewTestReturn {
  test: (cameraName: string, sourceName: string) => Promise<LiveViewTestResult>;
}

export function useLiveViewTest(): UseLiveViewTestReturn {
  const { wsTransport, iceServers } = useCameraUi();

  async function test(cameraName: string, sourceName: string): Promise<LiveViewTestResult> {
    if (!wsTransport) return { verdict: 'no_signaling', viewer: [], server: [] };
    return testLiveView({ wsTransport, iceServers: iceServers?.value, sourceName: createSourceName(cameraName, sourceName) });
  }

  return { test };
}
