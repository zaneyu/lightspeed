import { describe as suite, expect, it } from 'vitest';
import {
  DepthCalibrator,
  REST_INVERSE,
  describe,
  dopplerShift,
  invert3,
  mulMat3Vec,
  ringLayer,
  shiftedPrimaries,
  sliderToSpeed,
  speedToSlider,
  toHalf,
  wavelengthScale,
} from './physics';

suite('colour matrices', () => {
  it('REST_INVERSE inverts the rest-frame primaries', () => {
    const m = shiftedPrimaries(1);
    for (const v of [[1, 0, 0], [0, 1, 0], [0, 0, 1], [0.3, 0.6, 0.2]] as [number, number, number][]) {
      const back = mulMat3Vec(REST_INVERSE, mulMat3Vec(m, v));
      back.forEach((x, i) => expect(x).toBeCloseTo(v[i], 5));
    }
  });

  it('invert3 inverts a non-symmetric matrix', () => {
    const m = [2, 1, 0, 0, 1, 3, 1, 0, 1]; // column-major
    const inv = invert3(m as never);
    const v: [number, number, number] = [1, 2, 3];
    const back = mulMat3Vec(inv, mulMat3Vec(m as never, v));
    back.forEach((x, i) => expect(x).toBeCloseTo(v[i], 6));
  });
});

suite('Doppler', () => {
  it('is the identity at rest', () => {
    const out = dopplerShift([0.4, 0.5, 0.6], 0, 0);
    out.forEach((x, i) => expect(x).toBeCloseTo([0.4, 0.5, 0.6][i], 4));
  });

  it('turns approaching things bluer and receding things redder', () => {
    const grey: [number, number, number] = [0.5, 0.5, 0.5];
    // Positive beta = receding (depth increasing).
    const approach = dopplerShift(grey, -0.4, 0);
    const recede = dopplerShift(grey, 0.4, 0);
    expect(approach[2] - approach[0]).toBeGreaterThan(0);
    expect(recede[0] - recede[2]).toBeGreaterThan(0);
  });

  it('shrinks wavelengths symmetrically', () => {
    expect(wavelengthScale(0)).toBe(1);
    expect(wavelengthScale(0.3) * wavelengthScale(-0.3)).toBeCloseTo(1, 10);
    expect(wavelengthScale(-0.3)).toBeLessThan(1); // approaching: blueshift
  });
});

suite('helpers', () => {
  it('round-trips the speed dial', () => {
    for (const s of [0.5, 1.4, 3, 30, 250]) expect(sliderToSpeed(speedToSlider(s))).toBeCloseTo(s, 6);
    expect(sliderToSpeed(1)).toBe(Infinity);
  });

  it('wraps the ring buffer', () => {
    expect(ringLayer(5, 0, 180)).toBe(5);
    expect(ringLayer(5, 6, 180)).toBe(179);
    expect(ringLayer(0, 180, 180)).toBe(0);
  });

  it('converts to half floats', () => {
    expect(toHalf(1)).toBe(0x3c00);
    expect(toHalf(0.5)).toBe(0x3800);
    expect(toHalf(65504)).toBe(0x7bff);
  });

  it('maps the nearest disparity to near and the farthest to far', () => {
    const disparity = new Float32Array(100).map((_, i) => 1 + i / 99);
    const out = new Float32Array(100);
    const cal = new DepthCalibrator();
    cal.smoothing = 1;
    cal.toMetres(disparity, out, 0.5, 6);
    expect(out[99]).toBeLessThan(out[0]);
    expect(out[99]).toBeCloseTo(0.5, 1);
    expect(out[0]).toBeCloseTo(6, 0);
  });

  it('describes the delay in plain words', () => {
    expect(describe(Infinity, 6)).toMatch(/real speed/);
    expect(describe(3, 6)).toMatch(/2(\.0)? seconds in the past/);
  });
});
