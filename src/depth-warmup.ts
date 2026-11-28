/** Hold the startup dead zone until both time and sample-count gates pass. */
export class DepthWarmup {
  private firstAt: number | null = null;
  private fifteenthAt: number | null = null;
  private maps = 0;

  reset(): void { this.firstAt = this.fifteenthAt = null; this.maps = 0; }

  note(now: number): void {
    if (this.firstAt === null) this.firstAt = now;
    if (++this.maps === 15) this.fifteenthAt = now;
  }

  deadZone(now: number, measured: number): number {
    if (this.firstAt === null || this.fifteenthAt === null) return 0.6;
    const releaseAt = Math.max(this.firstAt + 2000, this.fifteenthAt);
    const eased = Math.min(1, Math.max(0, (now - releaseAt) / 1000));
    // Smoothstep gives zero slope at both ends of the one-second transition.
    const blend = eased * eased * (3 - 2 * eased);
    return 0.6 + (measured - 0.6) * blend;
  }
}
