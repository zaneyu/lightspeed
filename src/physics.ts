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
export function dopplerShift(rgb: Vec3, beta: number, beaming: number): Vec3 {
  const scale = wavelengthScale(beta);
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

/**
 * Turns Depth Anything's relative inverse depth (bigger = nearer, arbitrary
 * scale) into metres. A robust 2nd–98th percentile range, smoothed over time
 * so the scale doesn't flicker, maps onto [near, far] linearly in inverse depth.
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
      const t = Math.min(1, Math.max(0, (disparity[i] - this.lo) / span));
      out[i] = 1 / (invFar + t * (invNear - invFar));
    }
  }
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
