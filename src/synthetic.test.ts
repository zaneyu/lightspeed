import { expect, it } from 'vitest';
import { spheresAt } from './synthetic';

it('keeps every animated sphere at or below 1.05 m/s over 20 seconds', () => {
  const interval = 0.002;
  const sampleStep = 0.01;
  for (let time = 0; time <= 20; time += sampleStep) {
    const before = spheresAt(time);
    const after = spheresAt(time + interval);
    expect(after).toHaveLength(before.length);
    for (let i = 0; i < before.length; i++) {
      const a = before[i];
      const b = after[i];
      const speed = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z) / interval;
      expect(speed, `sphere ${i} at ${time.toFixed(2)} s`).toBeLessThanOrEqual(1.05);
    }
  }
});
