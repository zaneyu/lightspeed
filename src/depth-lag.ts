/** Accepted worker timings, in milliseconds; no wall clock or browser dependency. */
export class DepthLag {
  private latencyMs = NaN;
  private cadenceMs = NaN;
  private previousAt = NaN;

  constructor(private readonly alpha: number) {
    if (!Number.isFinite(alpha) || alpha <= 0 || alpha > 1) throw new RangeError('Invalid depth EMA alpha');
  }

  reset(): void { this.latencyMs = this.cadenceMs = this.previousAt = NaN; }

  note(sentAt: number, arrivedAt: number): void {
    if (!Number.isFinite(sentAt) || !Number.isFinite(arrivedAt) || sentAt < 0 || arrivedAt < sentAt
      || arrivedAt <= this.previousAt) return;
    const latency = arrivedAt - sentAt;
    this.latencyMs = Number.isFinite(this.latencyMs) ? this.latencyMs + 0.2 * (latency - this.latencyMs) : latency;
    if (Number.isFinite(this.previousAt)) {
      const cadence = arrivedAt - this.previousAt;
      this.cadenceMs = Number.isFinite(this.cadenceMs) ? this.cadenceMs + 0.2 * (cadence - this.cadenceMs) : cadence;
    }
    this.previousAt = arrivedAt;
  }

  /** EMA group delay is (1-alpha)/alpha samples, not its e-folding time. */
  get seconds(): number {
    if (!Number.isFinite(this.cadenceMs)) return 0; // need two accepted samples
    return (this.latencyMs + (1 - this.alpha) / this.alpha * this.cadenceMs) / 1000;
  }
}

export function depthLagFrames(seconds: number, frameDt: number, enabled: boolean): number {
  return enabled && Number.isFinite(seconds) && seconds >= 0 && Number.isFinite(frameDt) && frameDt > 0
    ? seconds / frameDt : 0;
}
