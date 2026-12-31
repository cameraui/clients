const HAVE_CURRENT_DATA = 2;

export function captureFrame(video: HTMLVideoElement, container: HTMLElement | null | undefined): string | undefined {
  if (video.readyState < HAVE_CURRENT_DATA || !video.videoWidth || !video.videoHeight) return undefined;
  const tileWidth = Math.round((container?.clientWidth || video.videoWidth) * (globalThis.devicePixelRatio || 1));
  const canvas = document.createElement('canvas');
  canvas.width = Math.min(video.videoWidth, tileWidth);
  canvas.height = Math.round((video.videoHeight * canvas.width) / video.videoWidth);
  try {
    canvas.getContext('2d')?.drawImage(video, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.8);
  } catch {
    // a frame the canvas may not read
    return undefined;
  }
}

export async function holdFrame(video: HTMLVideoElement, container: HTMLElement | null | undefined): Promise<(() => void) | undefined> {
  const picture = captureFrame(video, container);
  if (!picture) return undefined;

  const still = new Image();
  still.src = picture;
  await still.decode().catch(() => {});
  still.alt = '';
  still.className = video.className;
  still.style.cssText = video.style.cssText;
  still.style.pointerEvents = 'none';
  video.after(still);
  return () => still.remove();
}
