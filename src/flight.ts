import type { Vec3 } from './physics';

/** Velocity controls only: the viewpoint remains at the camera's position. */
export class Flight {
  enabled = false;
  readonly velocity: Vec3 = [0, 0, 0];
  private lastAt = 0;
  private transition: { from: Vec3; to: Vec3; at: number; ms: number } | null = null;

  get active(): boolean { return this.enabled || this.velocity.some(value => value !== 0); }

  command(forward: number, now: number, ms = 0): void {
    this.enabled = forward !== 0;
    this.lastAt = now;
    this.transition = ms > 0 ? { from: [...this.velocity], to: [0, 0, forward], at: now, ms } : null;
    if (!this.transition) this.velocity.splice(0, 3, 0, 0, forward);
  }

  toggle(enabled: boolean, now: number): void {
    this.command(enabled ? 0.7 : 0, now, enabled ? 0 : 1000);
  }

  takeOver(now: number): void { this.transition = null; this.lastAt = now; }

  update(now: number, speed: number, keys: ReadonlySet<string>): void {
    const dt = Math.min(0.1, Math.max(0, (now - this.lastAt) / 1000));
    this.lastAt = now;
    if (this.transition) {
      const { from, to, at, ms } = this.transition;
      const u = Math.min(1, Math.max(0, (now - at) / ms));
      const ease = u * u * (3 - 2 * u);
      for (let i = 0; i < 3; i++) this.velocity[i] = u === 1 ? to[i] : from[i] + (to[i] - from[i]) * ease;
      if (u === 1) this.transition = null;
    } else if (this.enabled) {
      this.velocity[2] += (Number(keys.has('i')) - Number(keys.has('k'))) * 0.5 * dt;
      this.velocity[0] += (Number(keys.has('l')) - Number(keys.has('j'))) * 0.5 * dt;
    }
    const c = speed === Infinity ? Infinity : Number.isFinite(speed) && speed > 0 ? speed : 0;
    this.velocity[0] = Math.max(-0.35 * c, Math.min(0.35 * c, this.velocity[0]));
    this.velocity[2] = Math.max(-0.6 * c, Math.min(0.6 * c, this.velocity[2]));
  }
}
