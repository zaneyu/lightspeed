import { describe, expect, it } from 'vitest';
import { screenToUv, turboRgb } from './time-map';

describe('screenToUv', () => {
  it('maps the center and crop edges into source UV coordinates', () => {
    expect(screenToUv(640, 400, { width: 1280, height: 800 }, 16 / 9, false)).toEqual({ u: 0.5, v: 0.5 });
    expect(screenToUv(0, 400, { width: 1280, height: 800 }, 16 / 9, false).u).toBeCloseTo(0.05);
  });

  it('mirrors the cropped horizontal source coordinate', () => {
    const normal = screenToUv(160, 400, { width: 1280, height: 800 }, 16 / 9, false);
    const mirrored = screenToUv(160, 400, { width: 1280, height: 800 }, 16 / 9, true);
    expect(mirrored.u).toBeCloseTo(1 - normal.u);
    expect(mirrored.v).toBe(normal.v);
  });
});

it('matches the shader Turbo polynomial at its endpoints', () => {
  expect(turboRgb(0)).toEqual([35, 23, 27]);
  expect(turboRgb(1)).toEqual([144, 13, 0]);
});
