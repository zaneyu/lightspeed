import { expect, it } from 'vitest';
import { DepthLag, depthLagFrames } from './depth-lag';

it('aligns 100ms worker latency plus the 0.5 EMA group delay at 100ms cadence', () => {
  const lag = new DepthLag(0.5);
  expect(lag.seconds).toBe(0);
  lag.note(0, 100);
  expect(lag.seconds).toBe(0);
  lag.note(100, 200);
  expect(lag.seconds).toBeCloseTo(0.2);
  expect(depthLagFrames(lag.seconds, 1 / 30, true)).toBeCloseTo(6);
  expect(depthLagFrames(lag.seconds, 1 / 60, true)).toBeCloseTo(12);
});

it('tracks latency and depth cadence independently when inference timing varies', () => {
  const lag = new DepthLag(0.5);
  lag.note(0, 100); lag.note(100, 200); lag.note(240, 400);
  // Latency EMA = 112ms, cadence EMA = 120ms.
  expect(lag.seconds).toBeCloseTo(0.232);
});

it('drops invalid or out-of-order samples and clears timing across recovery/loop boundaries', () => {
  const lag = new DepthLag(0.5);
  lag.note(0, 100);
  for (const [sent, received] of [[NaN, 200], [150, 140], [-10, 200], [0, Infinity], [0, 100]]) lag.note(sent, received);
  expect(lag.seconds).toBe(0);
  lag.note(100, 200); expect(lag.seconds).toBeCloseTo(0.2);
  lag.reset(); expect(lag.seconds).toBe(0);
  lag.note(1000, 1050); expect(lag.seconds).toBe(0);
  lag.note(1100, 1150); expect(lag.seconds).toBeCloseTo(0.15);
});

it('uses the discrete group delay for other smoothing factors', () => {
  for (const [alpha, expected] of [[1, 0.1], [0.25, 0.4]]) {
    const lag = new DepthLag(alpha); lag.note(0, 100); lag.note(100, 200);
    expect(lag.seconds).toBeCloseTo(expected);
  }
  for (const alpha of [0, -1, NaN, Infinity, 1.1]) expect(() => new DepthLag(alpha)).toThrow(RangeError);
});

it('keeps disabled/scene correction at zero and rejects invalid frame timing', () => {
  expect(depthLagFrames(0.2, 1 / 30, false)).toBe(0);
  for (const dt of [0, -1, NaN, Infinity]) expect(depthLagFrames(0.2, dt, true)).toBe(0);
  for (const seconds of [-1, NaN, Infinity]) expect(depthLagFrames(seconds, 1 / 30, true)).toBe(0);
});
