/** Each backwards media-time jump starts a new history/inference epoch. */
export class VideoClock {
  epoch = 0;
  private previous = -1;
  reset(): void { this.epoch++; this.previous = -1; }
  observe(time: number): { wrapped: boolean; dt: number | null } {
    const dt = this.previous < 0 ? null : time - this.previous;
    const wrapped = dt !== null && dt < 0;
    if (wrapped) this.epoch++;
    this.previous = time;
    return { wrapped, dt: wrapped ? null : dt };
  }
}

/** Recorded video stays on the local/offline host, just like model assets. */
export function localClipUrl(path: string, base: string): URL {
  const url = new URL(path, base);
  if (url.origin !== new URL(base).origin || !['http:', 'https:'].includes(url.protocol)) {
    throw new Error('Use a clip served from this app, for example clips/demo.mp4.');
  }
  return url;
}
