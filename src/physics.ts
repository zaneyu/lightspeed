// Pure maths for Lightspeed. Everything the shader does to colour and time is
// mirrored here so it can be unit-tested.

export type Vec3 = [number, number, number];
/** Column-major 3x3 matrix (same layout WebGL's uniformMatrix3fv expects). */
export type Mat3 = [number, number, number, number, number, number, number, number, number];

export interface SpeedPreset {
  label: string;
  speed: number; // metres per second; Infinity = real light
  key: string;
}

export const SPEED_PRESETS: SpeedPreset[] = [
  { label: 'Real light', speed: Infinity, key: '1' },
  { label: 'Cheetah', speed: 30, key: '2' },
  { label: 'Usain Bolt', speed: 10.4, key: '3' },
  { label: 'Jogging', speed: 3, key: '4' },
  { label: 'Walking', speed: 1.4, key: '5' },
];

/** Slowest light the dial allows (m/s). */
export const MIN_SPEED = 0.5;
/** Fastest finite light the dial allows (m/s); the end stop is Infinity. */
export const MAX_SPEED = 300;

/** Dial position t in [0, 1] -> speed of light. Left is slow, the far right is real light. */
export function sliderToSpeed(t: number): number {
  if (t >= 0.999) return Infinity;
  const u = Math.max(0, t) / 0.999;
  return MIN_SPEED * Math.pow(MAX_SPEED / MIN_SPEED, u);
}

export function speedToSlider(speed: number): number {
  if (!Number.isFinite(speed)) return 1;
  const s = Math.min(MAX_SPEED, Math.max(MIN_SPEED, speed));
  return (0.999 * Math.log(s / MIN_SPEED)) / Math.log(MAX_SPEED / MIN_SPEED);
}

/**
 * Relativistic Doppler: observed wavelength / emitted wavelength for a source
 * moving radially at beta = v/c (positive = receding, so > 1 = redshift).
 */
export function wavelengthScale(beta: number): number {
  const b = Math.max(-0.95, Math.min(0.95, beta));
  return Math.sqrt((1 + b) / (1 - b));
}

function boostTerms(nPrime: Vec3, beta: Vec3) {
  const b2 = beta.reduce((sum, value) => sum + value * value, 0);
  if (!Number.isFinite(b2) || b2 >= 1) throw new RangeError('Boost must be subluminal.');
  return { b2, gamma: 1 / Math.sqrt(1 - b2), projection: beta.reduce((sum, value, i) => sum + value * nPrime[i], 0) };
}

/** Display-to-camera direction; vectors point toward the source, not along photon travel. */
export function aberrateInverse(nPrime: Vec3, beta: Vec3): Vec3 {
  const { b2, gamma, projection } = boostTerms(nPrime, beta);
  if (b2 === 0) return [...nPrime];
  const coefficient = (gamma - 1) * projection / b2 - gamma;
  return nPrime.map((value, i) => (value + coefficient * beta[i]) / (gamma * (1 - projection))) as Vec3;
}

/** Traveller/camera frequency ratio for the traveller's display direction. */
export function boostDoppler(nPrime: Vec3, beta: Vec3): number {
  const { gamma, projection } = boostTerms(nPrime, beta);
  return 1 / (gamma * (1 - projection));
}

export function flightText(velocity: Vec3, speed: number): string {
  const magnitude = Math.hypot(...velocity);
  const beta = Number.isFinite(speed) && speed > 0 ? Math.min(0.9, magnitude / speed) : 0;
  const forward = velocity[2] < 0 ? 'back' : 'forward';
  const sideways = velocity[0] < 0 ? 'left' : 'right';
  const direction = Math.abs(velocity[0]) < 0.01 ? forward : Math.abs(velocity[2]) < 0.01 ? sideways : `${forward} and ${sideways}`;
  return `You: ${magnitude.toFixed(1)} m/s ${direction} · ${beta.toFixed(2)} of light speed · time ×${(1 / Math.sqrt(1 - beta * beta)).toFixed(2)}`;
}

// Wyman, Sloan & Shirley (2013) multi-lobe fit to the CIE 1931 observer.
function lobe(x: number, mu: number, s1: number, s2: number): number {
  const t = (x - mu) / (x < mu ? s1 : s2);
  return Math.exp(-0.5 * t * t);
}

export function cieXYZ(lambda: number): Vec3 {
  const x = 1.056 * lobe(lambda, 599.8, 37.9, 31.0) + 0.362 * lobe(lambda, 442.0, 16.0, 26.7) - 0.065 * lobe(lambda, 501.1, 20.4, 26.2);
  const y = 0.821 * lobe(lambda, 568.8, 46.9, 40.5) + 0.286 * lobe(lambda, 530.9, 16.3, 31.1);
  const z = 1.217 * lobe(lambda, 437.0, 11.8, 36.0) + 0.681 * lobe(lambda, 459.0, 26.0, 13.8);
  return [x, y, z];
}

export function xyzToLinearSrgb([x, y, z]: Vec3): Vec3 {
  return [
    3.2406 * x - 1.5372 * y - 0.4986 * z,
    -0.9689 * x + 1.8758 * y + 0.0415 * z,
    0.0557 * x - 0.204 * y + 1.057 * z,
  ];
}

/** Wavelengths (nm) standing in for a pixel's red, green and blue light. */
export const PRIMARY_WAVELENGTHS: Vec3 = [600, 545, 450];

/**
 * Linear sRGB of light at `lambda`. Light shifted past the edge of the visible
 * band is pinned to the edge and fades to 30%, so a strong blueshift reads as
 * deep violet rather than going black (cameras record no UV or infrared to
 * shift in from the other side).
 */
export function spectralRgb(lambda: number): Vec3 {
  // Fold into 415-685 nm so extreme shifts read as deep violet/red, not black.
  const folded = 550 + 135 * Math.tanh((lambda - 550) / 135);
  return xyzToLinearSrgb(cieXYZ(folded));
}

/** Columns are the RGB of each primary after scaling its wavelength by `scale`. */
export function shiftedPrimaries(scale: number): Mat3 {
  const r = spectralRgb(PRIMARY_WAVELENGTHS[0] * scale);
  const g = spectralRgb(PRIMARY_WAVELENGTHS[1] * scale);
  const b = spectralRgb(PRIMARY_WAVELENGTHS[2] * scale);
  return [...r, ...g, ...b] as Mat3;
}

export function invert3(m: Mat3): Mat3 {
  // Row-major view: M[r][c] = m[c * 3 + r].
  const a = m[0], b = m[3], c = m[6];
  const d = m[1], e = m[4], f = m[7];
  const g = m[2], h = m[5], i = m[8];
  const A = e * i - f * h;
  const B = -(d * i - f * g);
  const C = d * h - e * g;
  const det = a * A + b * B + c * C;
  if (Math.abs(det) < 1e-12) throw new Error('matrix is singular');
  const k = 1 / det;
  // Row-major inverse rows, written back column-major.
  const r00 = A * k, r01 = -(b * i - c * h) * k, r02 = (b * f - c * e) * k;
  const r10 = B * k, r11 = (a * i - c * g) * k, r12 = -(a * f - c * d) * k;
  const r20 = C * k, r21 = -(a * h - b * g) * k, r22 = (a * e - b * d) * k;
  return [r00, r10, r20, r01, r11, r21, r02, r12, r22];
}

export function mulMat3Vec(m: Mat3, v: Vec3): Vec3 {
  return [
    m[0] * v[0] + m[3] * v[1] + m[6] * v[2],
    m[1] * v[0] + m[4] * v[1] + m[7] * v[2],
    m[2] * v[0] + m[5] * v[1] + m[8] * v[2],
  ];
}

/** Inverse of the rest-frame primaries: turns a pixel's RGB into primary weights. */
export const REST_INVERSE: Mat3 = invert3(shiftedPrimaries(1));

/** CPU reference for the shader's Doppler colour shift (linear RGB in and out). */
export function dopplerShift(rgb: Vec3, beta: number, beaming: number, boostFrequency = 1): Vec3 {
  const scale = wavelengthScale(beta) / boostFrequency;
  const weights = mulMat3Vec(REST_INVERSE, rgb);
  const moved = mulMat3Vec(shiftedPrimaries(scale), weights).map((x) => Math.max(0, x)) as Vec3;
  const luma = (c: Vec3) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  const keep = Math.min(luma(rgb) / Math.max(luma(moved), 1e-4), 4);
  const gain = keep * Math.pow(1 / scale, beaming); // relativistic beaming: approaching = brighter
  return [moved[0] * gain, moved[1] * gain, moved[2] * gain];
}

/** Ring-buffer layer holding the frame captured `framesAgo` frames before `head`. */
export function ringLayer(head: number, framesAgo: number, layers: number): number {
  return (((head - Math.round(framesAgo)) % layers) + layers) % layers;
}

/** How long light takes to cross `metres` at `speed` m/s. */
export function lightDelay(metres: number, speed: number): number {
  return Number.isFinite(speed) ? metres / speed : 0;
}

export const RETARDED_THICKNESS_M = 0.3;

/** CPU mirror of the bounded crossing search; null selects the legacy shader fallback. */
export function firstRetardedRoot(depthAtK: (k: number) => number, framesPerMetre: number, maxK: number): number | null {
  if (framesPerMetre === 0) return 0;
  if (!Number.isFinite(framesPerMetre) || framesPerMetre < 0 || !Number.isFinite(maxK) || maxK < 0) return null;
  let previousK = 0;
  let previousG = depthAtK(0) * framesPerMetre;
  if (previousG <= 0) return 0;
  const stepK = Math.max(2, maxK / 96);
  for (let tap = 1; tap <= 96; tap++) {
    const currentK = Math.min(tap * stepK, maxK);
    const currentG = depthAtK(currentK) * framesPerMetre - currentK;
    if (previousG > 0 && currentG <= 0 && currentG >= -(RETARDED_THICKNESS_M * framesPerMetre + stepK)) {
      const interpolated = previousK + (currentK - previousK) * previousG / (previousG - currentG);
      return Math.max(previousK, Math.min(currentK, depthAtK(interpolated) * framesPerMetre));
    }
    previousK = currentK;
    previousG = currentG;
    if (currentK >= maxK) break;
  }
  return null;
}

/** Personal delay, based on the independent eye-gap distance rather than scale. */
export function faceDelayText(metres: number, speed: number): string | null {
  if (!Number.isFinite(metres) || metres < 0.2 || metres > 4) return null;
  if (speed === Infinity) return "You're seeing your face a few nanoseconds late";
  if (!Number.isFinite(speed) || speed <= 0) return null;
  const delay = metres / speed;
  if (!Number.isFinite(delay)) return null;
  const seconds = delay < 10 ? (Math.round(delay * 20) / 20).toFixed(2) : delay.toFixed(1);
  return `You're seeing your face ${seconds} s late`;
}

/**
 * Turns Depth Anything's relative inverse depth (bigger = nearer, arbitrary
 * scale) into metres. A robust 2nd–98th percentile range, smoothed over time
 * so the scale doesn't flicker, maps onto [near, far] linearly in inverse depth.
 * Allow 30% past the near percentile so an approaching face doesn't saturate.
 */
export class DepthCalibrator {
  private lo = NaN;
  private hi = NaN;
  private sample: Float32Array = new Float32Array(0);

  constructor(public smoothing = 0.15) {}

  reset(): void {
    this.lo = NaN;
    this.hi = NaN;
  }

  /** Metres for one disparity value under the current (smoothed) range; NaN before the first map. */
  metresAt(disparity: number, near: number, far: number): number {
    const span = Math.max(1e-6, this.hi - this.lo);
    const t = Math.min(1.3, Math.max(0, (disparity - this.lo) / span));
    return 1 / (1 / far + t * (1 / near - 1 / far));
  }

  toMetres(disparity: Float32Array, out: Float32Array, near: number, far: number): void {
    const stride = Math.max(1, Math.floor(disparity.length / 4096));
    const n = Math.floor(disparity.length / stride);
    if (this.sample.length !== n) this.sample = new Float32Array(n);
    for (let i = 0; i < n; i++) this.sample[i] = disparity[i * stride];
    this.sample.sort();
    const lo = this.sample[Math.floor(n * 0.02)];
    const hi = this.sample[Math.min(n - 1, Math.floor(n * 0.98))];
    if (Number.isNaN(this.lo)) {
      this.lo = lo;
      this.hi = hi;
    } else {
      this.lo += (lo - this.lo) * this.smoothing;
      this.hi += (hi - this.hi) * this.smoothing;
    }
    const span = Math.max(1e-6, this.hi - this.lo);
    const invNear = 1 / near;
    const invFar = 1 / far;
    for (let i = 0; i < disparity.length; i++) {
      const t = Math.min(1.3, Math.max(0, (disparity[i] - this.lo) / span));
      out[i] = 1 / (invFar + t * (invNear - invFar));
    }
  }
}

/**
 * Monocular depth models flicker as a whole: each frame's disparity comes out
 * with a slightly different global scale and offset. Fit `ref ≈ a·src + b` by
 * least squares on a subsample, drop the worst residuals (moving things, which
 * really did change), refit, and write `a·src + b` to `out`. Still parts of
 * the scene then hold steady, while motion survives. Returns [a, b].
 */
export function alignAffine(src: Float32Array, ref: Float32Array, out: Float32Array, stride = 5): [number, number] {
  const n = Math.floor(src.length / stride);
  const keep = new Uint8Array(n).fill(1);
  let a = 1;
  let b = 0;
  for (let pass = 0; pass < 2; pass++) {
    let sx = 0, sy = 0, sxx = 0, sxy = 0, m = 0;
    for (let i = 0; i < n; i++) {
      if (!keep[i]) continue;
      const x = src[i * stride];
      const y = ref[i * stride];
      sx += x; sy += y; sxx += x * x; sxy += x * y; m++;
    }
    const det = m * sxx - sx * sx;
    if (m < 10 || Math.abs(det) < 1e-12) break;
    a = (m * sxy - sx * sy) / det;
    b = (sy - a * sx) / m;
    if (pass === 0) {
      const r = new Float32Array(n);
      for (let i = 0; i < n; i++) r[i] = Math.abs(a * src[i * stride] + b - ref[i * stride]);
      const sorted = Float32Array.from(r).sort();
      const limit = 2.5 * sorted[Math.floor(n * 0.5)] + 1e-6;
      for (let i = 0; i < n; i++) keep[i] = r[i] <= limit ? 1 : 0;
    }
  }
  if (!(a > 0.5 && a < 2) || !Number.isFinite(b)) {
    out.set(src); // a wild fit means the scene changed: start again from this frame
    return [1, 0];
  }
  for (let i = 0; i < src.length; i++) out[i] = a * src[i] + b;
  return [a, b];
}

/** Average adult interpupillary distance in metres (about 63 mm, with a spread of about ±4 mm). */
export const EYE_SEPARATION_M = 0.063;

/**
 * Pinhole camera: how far away a face is, from how many pixels apart its eyes
 * appear. `imageWidthPx` and `hfovDegrees` are the frame's width and horizontal
 * field of view. Turning the head shrinks the eye gap, so this errs long.
 */
export function faceDistance(eyeGapPx: number, imageWidthPx: number, hfovDegrees: number, eyeSeparation = EYE_SEPARATION_M): number {
  const focalPx = imageWidthPx / 2 / Math.tan((hfovDegrees * Math.PI) / 360);
  return (focalPx * eyeSeparation) / Math.max(1e-6, eyeGapPx);
}

/** Calibrate a still face; preserve radial motion instead of scaling it away. */
export function shouldUpdateScale(previousMetres: number, metres: number, dtSeconds: number): boolean {
  if (!Number.isFinite(metres) || metres < 0.2 || metres > 4) return false;
  if (!Number.isFinite(previousMetres) || previousMetres < 0.2 || previousMetres > 4) return true;
  return Number.isFinite(dtSeconds) && dtSeconds > 0 && Math.abs(metres - previousMetres) / dtSeconds <= 0.25;
}

/**
 * Median of the values inside a box of a row-major `width` x `height` map. The
 * box is in normalised [0, 1] coordinates, the same top-left origin as the map.
 * Returns NaN for an empty box.
 */
export function medianInBox(map: Float32Array, width: number, height: number, x0: number, y0: number, x1: number, y1: number): number {
  const ax = Math.max(0, Math.floor(Math.min(x0, x1) * width));
  const bx = Math.min(width - 1, Math.ceil(Math.max(x0, x1) * width));
  const ay = Math.max(0, Math.floor(Math.min(y0, y1) * height));
  const by = Math.min(height - 1, Math.ceil(Math.max(y0, y1) * height));
  const values: number[] = [];
  for (let y = ay; y <= by; y++) for (let x = ax; x <= bx; x++) values.push(map[y * width + x]);
  if (values.length === 0) return NaN;
  values.sort((a, b) => a - b);
  return values[Math.floor(values.length / 2)];
}

/** Per-pixel exponential smoothing of depth maps, to stop pixels jittering in time. */
export function smoothInto(prev: Float32Array, next: Float32Array, alpha: number): void {
  for (let i = 0; i < prev.length; i++) prev[i] += (next[i] - prev[i]) * alpha;
}

/** Value at quantile q (0..1) of a subsample of `values`. */
export function quantile(values: Float32Array, q: number): number {
  const stride = Math.max(1, Math.floor(values.length / 2048));
  const n = Math.floor(values.length / stride);
  const s = new Float32Array(n);
  for (let i = 0; i < n; i++) s[i] = values[i * stride];
  s.sort();
  return s[Math.min(n - 1, Math.max(0, Math.floor(q * n)))];
}

const f32 = new Float32Array(1);
const u32 = new Uint32Array(f32.buffer);

/** IEEE 754 float -> half float bits (round to nearest), for R16F textures. */
export function toHalf(value: number): number {
  f32[0] = value;
  const x = u32[0];
  const sign = (x >>> 16) & 0x8000;
  const exp = ((x >>> 23) & 0xff) - 127 + 15;
  const mant = x & 0x7fffff;
  if (exp <= 0) {
    if (exp < -10) return sign;
    const m = (mant | 0x800000) >> (1 - exp);
    return sign | ((m + 0x1000) >> 13);
  }
  if (exp >= 31) return sign | 0x7c00;
  const half = sign | (exp << 10) | (mant >> 13);
  return half + ((mant >> 12) & 1);
}

export function toHalfArray(src: Float32Array, dst: Uint16Array): void {
  for (let i = 0; i < src.length; i++) dst[i] = toHalf(src[i]);
}

export function formatSpeed(speed: number): string {
  if (!Number.isFinite(speed)) return '299,792,458';
  if (speed < 10) return speed.toFixed(1);
  return Math.round(speed).toString();
}

/** One plain sentence for the caption under the big readout. */
export function describe(speed: number, farMetres: number): string {
  if (!Number.isFinite(speed)) return 'Light at its real speed. Everything you see is about 10 nanoseconds old.';
  const delay = lightDelay(farMetres, speed);
  const d = delay < 10 ? delay.toFixed(1) : Math.round(delay).toString();
  return `Light at ${formatSpeed(speed)} m/s. The back of the room is ${d} seconds in the past.`;
}
