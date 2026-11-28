import { describe, expect, it } from 'vitest';
import { localClipUrl, VideoClock } from './video-source';

describe('recorded-video epochs', () => {
  it('keeps normal and repeated frames in the same history', () => {
    const clock = new VideoClock();
    expect(clock.observe(0)).toEqual({ wrapped: false, dt: null });
    expect(clock.observe(1 / 30)).toEqual({ wrapped: false, dt: 1 / 30 });
    expect(clock.observe(1 / 30)).toEqual({ wrapped: false, dt: 0 });
    expect(clock.epoch).toBe(0);
  });
  it('invalidates an in-flight inference on every backwards seek or loop', () => {
    const clock = new VideoClock();
    clock.observe(4);
    const inFlightEpoch = clock.epoch;
    expect(clock.observe(0)).toEqual({ wrapped: true, dt: null });
    expect(inFlightEpoch).not.toBe(clock.epoch);
    clock.observe(3);
    clock.observe(1);
    expect(clock.epoch).toBe(2);
  });
  it('does not confuse a forward gap with a loop', () => {
    const clock = new VideoClock();
    clock.observe(1);
    expect(clock.observe(5)).toEqual({ wrapped: false, dt: 4 });
    expect(clock.epoch).toBe(0);
  });
});
it('accepts local clip paths but refuses online or non-HTTP sources', () => {
  expect(localClipUrl('clips/demo.mp4', 'http://localhost:5176/').href).toBe('http://localhost:5176/clips/demo.mp4');
  expect(() => localClipUrl('https://example.com/demo.mp4', 'http://localhost:5176/')).toThrow('served from this app');
  expect(() => localClipUrl('file:///tmp/demo.mp4', 'http://localhost:5176/')).toThrow('served from this app');
});
