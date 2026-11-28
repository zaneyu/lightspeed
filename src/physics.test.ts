import { describe as suite, expect, it } from 'vitest';
import {
  DepthCalibrator,
  REST_INVERSE,
  describe,
  dopplerShift,
  faceDistance,
  firstRetardedRoot,
  faceDelayText,
  shouldUpdateScale,
  alignAffine,
  medianInBox,
  invert3,
  mulMat3Vec,
  ringLayer,
  shiftedPrimaries,
  sliderToSpeed,
  speedToSlider,
  toHalf,
  wavelengthScale,
  aberrateInverse,
  boostDoppler,
  flightText,
  type Vec3,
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
  it('round-trips inverse aberration for non-axis boosts and keeps directions unit length', () => {
    const beta: Vec3 = [0.2, -0.1, 0.3];
    const inverse = beta.map(value => -value) as Vec3;
    for (const n of [[0, 0, 1], [1, 0, 0], [0.3, 0.4, Math.sqrt(0.75)]] as Vec3[]) {
      const displayed = aberrateInverse(n, inverse);
      expect(Math.hypot(...displayed)).toBeCloseTo(1, 10);
      aberrateInverse(displayed, beta).forEach((value, i) => expect(value).toBeCloseTo(n[i], 10));
    }
  });

  it('matches axial Doppler and the forward aberration cosine law', () => {
    expect(boostDoppler([0, 0, 1], [0, 0, 0.6])).toBeCloseTo(Math.sqrt(1.6 / 0.4), 10);
    const cosine = 0.3, beta = 0.5;
    const displayed = aberrateInverse([Math.sqrt(1 - cosine * cosine), 0, cosine], [0, 0, -beta]);
    expect(displayed[2]).toBeCloseTo((cosine + beta) / (1 + beta * cosine), 10);
    expect(boostDoppler([0.5, 0, Math.sqrt(0.75)], [0.3, 0, 0])).toBeGreaterThan(1);
    expect(boostDoppler([-0.5, 0, Math.sqrt(0.75)], [0.3, 0, 0])).toBeLessThan(1);
  });

  it('leaves zero boost exact and composes traveller and source colour shifts', () => {
    const direction: Vec3 = [0.3, 0.4, Math.sqrt(0.75)], grey: Vec3 = [0.5, 0.5, 0.5];
    expect(aberrateInverse(direction, [0, 0, 0])).toEqual(direction);
    expect(boostDoppler(direction, [0, 0, 0])).toBe(1);
    expect(dopplerShift(grey, 0.3, 1.5, 1)).toEqual(dopplerShift(grey, 0.3, 1.5));
    const blue = dopplerShift(grey, 0, 0, 1.3);
    expect(blue[2]).toBeGreaterThan(blue[0]);
    expect(() => boostDoppler(direction, [0, 0, 1])).toThrow('subluminal');
    expect(flightText([0, 0, 0.8], 1.4)).toBe('You: 0.8 m/s forward · 0.57 of light speed · time ×1.22');
    expect(flightText([0, 0, 0.8], Infinity)).toContain('0.00 of light speed · time ×1.00');
  });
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
  it('finds the static retarded delay and the most recent near-object root', () => {
    const framesPerMetre = 30 / 1.4;
    expect(firstRetardedRoot(() => 2.5, framesPerMetre, 179)).toBeCloseTo(2.5 * framesPerMetre, 8);
    const depth = (k: number) => k >= 10 && k <= 13 ? 0.5 : 4;
    const root = firstRetardedRoot(depth, framesPerMetre, 179);
    expect(root).toBeCloseTo(0.5 * framesPerMetre, 8);
    expect(root).toBeGreaterThanOrEqual(10);
    expect(root).toBeLessThanOrEqual(13);
    // CPU-only baseline: the old fixed point starts on the background and stays there.
    let previous = 0;
    for (let i = 0; i < 3; i++) previous = depth(previous) * framesPerMetre;
    expect(previous).toBeCloseTo(4 * framesPerMetre, 8);
  });

  it('uses the current frame for real light and reports roots beyond the horizon as absent', () => {
    expect(firstRetardedRoot(() => { throw new Error('No march for real light'); }, 0, 179)).toBe(0);
    expect(firstRetardedRoot(() => 6, 30 / 0.5, 179)).toBeNull();
    expect(firstRetardedRoot(() => 1, 30, 0)).toBeNull();
    expect(firstRetardedRoot(() => 0, 30, 0)).toBe(0);
  });

  it('rejects a late depth jump that the photon has already passed, then finds the background', () => {
    const framesPerMetre = 30 / 1.4;
    const depth = (k: number) => k >= 60 && k <= 70 ? 0.5 : 4;
    expect(firstRetardedRoot(depth, framesPerMetre, 179)).toBeCloseTo(4 * framesPerMetre, 8);
  });

  it('includes the last partial step, keeps refinement inside the first bracket and bounds work', () => {
    expect(firstRetardedRoot(() => 1.75, 10, 17.5)).toBeCloseTo(17.5, 8);
    const discontinuous = (k: number) => k < 10 ? 4 : 0.2;
    expect(firstRetardedRoot(discontinuous, 30 / 1.4, 179)).toBeGreaterThanOrEqual(8);
    expect(firstRetardedRoot(discontinuous, 30 / 1.4, 179)).toBeLessThanOrEqual(10);
    let taps = 0;
    expect(firstRetardedRoot(() => { taps++; return 100; }, 20, 1000)).toBeNull();
    expect(taps).toBe(97); // initial depth plus at most 96 march taps
  });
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

suite('face auto-calibration', () => {
  it('describes face delay with the requested rounding and hides invalid distances', () => {
    expect(faceDelayText(1, 1.4)).toBe("You're seeing your face 0.70 s late");
    expect(faceDelayText(1.46, 2)).toBe("You're seeing your face 0.75 s late");
    expect(faceDelayText(2, 0.1)).toBe("You're seeing your face 20.0 s late");
    expect(faceDelayText(2, 0.2)).toBe("You're seeing your face 10.0 s late");
    expect(faceDelayText(1, Infinity)).toBe("You're seeing your face a few nanoseconds late");
    expect(faceDelayText(0.2, 1)).not.toBeNull();
    expect(faceDelayText(4, 1)).not.toBeNull();
    for (const metres of [0.19, 4.01, NaN, Infinity]) expect(faceDelayText(metres, 1)).toBeNull();
    for (const speed of [0, -1, -Infinity, NaN]) expect(faceDelayText(1, speed)).toBeNull();
  });
  it('permits a first/still sighting but preserves fast approach and recession', () => {
    expect(shouldUpdateScale(NaN, 1, 0)).toBe(true);
    expect(shouldUpdateScale(1, 1, 0.2)).toBe(true);
    expect(shouldUpdateScale(1, 1.125, 0.5)).toBe(true); // exactly 0.25 m/s
    expect(shouldUpdateScale(1, 0.5, 0.2)).toBe(false);
    expect(shouldUpdateScale(0.5, 1, 0.2)).toBe(false);
    for (const dt of [0, -1, NaN, Infinity]) expect(shouldUpdateScale(1, 1, dt)).toBe(false);
    for (const metres of [0.1, 4.1, NaN, Infinity]) expect(shouldUpdateScale(1, metres, 0.2)).toBe(false);
  });

  it('extrapolates nearer than near monotonically, identically in map and scalar paths', () => {
    const calibrator = new DepthCalibrator(0); // freeze the initial percentile range
    const ramp = Float32Array.from({ length: 1000 }, (_, i) => i / 999);
    calibrator.toMetres(ramp, new Float32Array(ramp.length), 0.5, 6);
    const lo = ramp[20], hi = ramp[980], span = hi - lo;
    const samples = Float32Array.from([1, 1.1, 1.2, 1.3, 2], t => lo + t * span);
    const depths = new Float32Array(samples.length);
    calibrator.toMetres(samples, depths, 0.5, 6);
    expect(depths[0]).toBeCloseTo(0.5, 6);
    for (let i = 1; i < 4; i++) expect(depths[i]).toBeLessThan(depths[i - 1]);
    expect(depths[4]).toBeCloseTo(depths[3], 6); // saturate only at t = 1.3
    samples.forEach((sample, i) => expect(calibrator.metresAt(sample, 0.5, 6)).toBeCloseTo(depths[i], 6));
    expect(wavelengthScale((depths[2] - depths[0]) / 0.2 / 1.4)).toBeLessThan(1);
  });

  it('keeps extrapolated depth finite and positive throughout the actual slider ranges', () => {
    const calibrator = new DepthCalibrator(0);
    const ramp = Float32Array.from({ length: 1000 }, (_, i) => i / 999);
    calibrator.toMetres(ramp, new Float32Array(ramp.length), 0.5, 6);
    const lo = ramp[20], span = ramp[980] - lo;
    for (let nearStep = 0; nearStep <= 36; nearStep++) {
      for (let farStep = 0; farStep <= 36; farStep++) {
        for (const t of [0, 0.5, 1, 1.3]) {
          const depth = calibrator.metresAt(lo + t * span, 0.2 + nearStep * 0.05, 2 + farStep * 0.5);
          expect(Number.isFinite(depth)).toBe(true);
          expect(depth).toBeGreaterThan(0);
        }
      }
    }
  });
  it('faceDistance follows the pinhole model', () => {
    // 90 degree FOV on a 1000 px frame: focal length 500 px, so 63 mm eyes 31.5 px apart are 1 m away.
    expect(faceDistance(31.5, 1000, 90)).toBeCloseTo(1, 6);
    expect(faceDistance(63, 1000, 90)).toBeCloseTo(0.5, 6);
  });

  it('medianInBox reads the box with a top-left origin', () => {
    const w = 4, h = 4;
    const map = new Float32Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) map[y * w + x] = y < 2 ? 1 : 9;
    expect(medianInBox(map, w, h, 0, 0, 1, 0.25)).toBe(1); // top rows
    expect(medianInBox(map, w, h, 0, 0.8, 1, 1)).toBe(9); // bottom rows
  });

  it('DepthCalibrator.metresAt agrees with toMetres', () => {
    const c = new DepthCalibrator();
    const disp = new Float32Array(1000).map((_, i) => 1 + i / 500);
    const out = new Float32Array(disp.length);
    c.toMetres(disp, out, 0.5, 6);
    expect(c.metresAt(disp[400], 0.5, 6)).toBeCloseTo(out[400], 5);
  });
});

suite('alignAffine', () => {
  it('undoes a global scale and offset while keeping a moving patch', () => {
    const ref = new Float32Array(2000).map((_, i) => 1 + (i % 50) / 25);
    const src = ref.map((v) => (v - 0.1) / 1.2); // the same scene, flickered
    for (let i = 0; i < 100; i++) src[i] += 0.5; // and something that really moved
    const out = new Float32Array(src.length);
    const [a, b] = alignAffine(src, ref, out);
    expect(a).toBeCloseTo(1.2, 3);
    expect(b).toBeCloseTo(0.1, 3);
    expect(out[1500]).toBeCloseTo(ref[1500], 4);
    expect(out[50] - ref[50]).toBeCloseTo(0.6, 3); // the moved patch keeps its change (0.5 x 1.2)
  });
});
