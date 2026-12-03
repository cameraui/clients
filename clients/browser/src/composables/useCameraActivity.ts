import { computed, toValue, watch } from 'vue';

import type { ComputedRef, MaybeRefOrGetter } from 'vue';
import type { CameraActivity } from '../server/index.js';
import type { ReactiveCameraDevice } from '../types.js';

export const NO_CAMERA_ACTIVITY: CameraActivity = { motion: false, objects: [], attributes: [] };

export function useCameraActivity(device: MaybeRefOrGetter<ReactiveCameraDevice | undefined>): ComputedRef<CameraActivity> {
  watch(
    () => toValue(device),
    (current, _previous, onCleanup) => {
      if (current) onCleanup(current.retainActivity());
    },
    { immediate: true },
  );
  return computed(() => toValue(device)?.activity.value ?? NO_CAMERA_ACTIVITY);
}
