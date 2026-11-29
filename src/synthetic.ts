// A ray-traced test room with exact depth, so Lightspeed can be shown (and
// checked) without a camera. Two clocks make the effect readable at a glance:
// at slow light the clock on the back wall runs visibly behind the near one.

interface Hit {
  t: number;
  r: number;
  g: number;
  b: number;
  nx: number;
  ny: number;
  nz: number;
}

interface Sphere {
  x: number;
  y: number;
  z: number;
  r: number;
  col: [number, number, number];
}

export const SCENE_HFOV = 72;

export function sceneRay(px: number, py: number, w: number, h: number, tanX: number): [number, number, number] {
  const x = ((2 * (px + 0.5)) / w - 1) * tanX;
  const y = -((2 * (py + 0.5)) / h - 1) * tanX * (h / w);
  const n = Math.hypot(x, y, 1);
  return [x / n, y / n, 1 / n];
}

const ROOM = { floor: -1.3, ceiling: 1.7, wall: 3.4, back: 8 };
const FAR_CLOCK = { x: 0, y: 0.35, z: ROOM.back, r: 0.75 };
const NEAR_CLOCK = { x: -0.42, y: 0.16, z: 1.3, r: 0.2 };
const CLOCK_PERIOD = 10; // seconds per revolution, so lag is easy to read

export function spheresAt(time: number): Sphere[] {
  const list: Sphere[] = [
    // Swings towards and away from the camera at up to 1 m/s: the Doppler showcase.
    { x: 1.05, y: -0.45, z: 4.6 + 2.0 * Math.sin(time * 0.5), r: 0.5, col: [0.95, 0.95, 0.95] },
    // Crosses the room sideways at constant depth.
    { x: 2.3 * Math.sin(time * 0.45), y: 0.95, z: 3.2, r: 0.3, col: [1.0, 0.55, 0.15] },
  ];
  // A ring of eight orbiting in depth: its far side lags its near side.
  for (let i = 0; i < 8; i++) {
    const a = time * 0.8 + (i * Math.PI) / 4;
    const hue = i / 8;
    list.push({
      x: -1.5 + 1.25 * Math.cos(a),
      y: -0.75,
      z: 5 + 1.25 * Math.sin(a),
      r: 0.2,
      col: [0.5 + 0.5 * Math.cos(6.283 * hue), 0.5 + 0.5 * Math.cos(6.283 * (hue - 0.33)), 0.5 + 0.5 * Math.cos(6.283 * (hue - 0.67))],
    });
  }
  return list;
}

/** Colour of a clock face at offset (dx, dy) from its centre (radius 1), at `time`. */
function clockFace(dx: number, dy: number, time: number): [number, number, number] {
  const d = Math.hypot(dx, dy);
  if (d > 0.93) return [0.08, 0.08, 0.09]; // bezel
  const angle = (time / CLOCK_PERIOD) * Math.PI * 2;
  const hx = Math.sin(angle);
  const hy = Math.cos(angle);
  const along = dx * hx + dy * hy;
  const across = Math.abs(dx * hy - dy * hx);
  if (along > -0.1 && along < 0.85 && across < 0.045) return [0.9, 0.12, 0.1]; // hand
  const tickAngle = Math.atan2(dx, dy) / (Math.PI / 6);
  if (d > 0.75 && Math.abs(tickAngle - Math.round(tickAngle)) < 0.08) return [0.1, 0.1, 0.12];
  return [0.93, 0.92, 0.88];
}

function trace(dx: number, dy: number, dz: number, time: number, spheres: Sphere[], wantColour: boolean): Hit {
  let best: Hit = { t: Infinity, r: 0, g: 0, b: 0, nx: 0, ny: 0, nz: -1 };

  // Room box (camera at the origin, looking down +z).
  const planes: [number, number, number, number][] = [
    [dy, ROOM.floor, 0, 1],
    [dy, ROOM.ceiling, 0, -1],
    [dx, -ROOM.wall, 1, 0],
    [dx, ROOM.wall, -1, 0],
  ];
  for (const [dir, pos, axisIsX, sign] of planes) {
    if (dir === 0) continue;
    const t = pos / dir;
    if (t > 0 && t < best.t) {
      const isX = axisIsX !== 0;
      best = { t, r: 0, g: 0, b: 0, nx: isX ? axisIsX : 0, ny: isX ? 0 : sign, nz: 0 };
    }
  }
  const tBack = ROOM.back / dz;
  if (tBack < best.t) best = { t: tBack, r: 0, g: 0, b: 0, nx: 0, ny: 0, nz: -1 };

  let sphereHit: Sphere | null = null;
  for (const s of spheres) {
    const b = dx * s.x + dy * s.y + dz * s.z;
    const c = s.x * s.x + s.y * s.y + s.z * s.z - s.r * s.r;
    const disc = b * b - c;
    if (disc < 0) continue;
    const t = b - Math.sqrt(disc);
    if (t > 0 && t < best.t) {
      best = { t, r: 0, g: 0, b: 0, nx: 0, ny: 0, nz: 0 };
      sphereHit = s;
    }
  }

  // The near clock is a flat disc facing the camera.
  const tNear = NEAR_CLOCK.z / dz;
  const nearDx = (dx * tNear - NEAR_CLOCK.x) / NEAR_CLOCK.r;
  const nearDy = (dy * tNear - NEAR_CLOCK.y) / NEAR_CLOCK.r;
  const onNearClock = tNear < best.t && Math.hypot(nearDx, nearDy) <= 1;
  if (onNearClock) best = { t: tNear, r: 0, g: 0, b: 0, nx: 0, ny: 0, nz: -1 };

  if (!wantColour) return best;

  const px = dx * best.t;
  const py = dy * best.t;
  const pz = dz * best.t;
  let base: [number, number, number];
  if (onNearClock) {
    base = clockFace(nearDx, nearDy, time);
  } else if (sphereHit) {
    best.nx = (px - sphereHit.x) / sphereHit.r;
    best.ny = (py - sphereHit.y) / sphereHit.r;
    best.nz = (pz - sphereHit.z) / sphereHit.r;
    base = sphereHit.col;
  } else if (best.nz === -1 && Math.abs(pz - ROOM.back) < 1e-3) {
    const fx = (px - FAR_CLOCK.x) / FAR_CLOCK.r;
    const fy = (py - FAR_CLOCK.y) / FAR_CLOCK.r;
    if (Math.hypot(fx, fy) <= 1) base = clockFace(fx, fy, time);
    else base = Math.floor(py * 2.5) % 2 === 0 ? [0.36, 0.42, 0.52] : [0.31, 0.37, 0.47];
  } else if (best.ny === 1) {
    const check = (Math.floor(px * 1.4) + Math.floor(pz * 1.4)) & 1;
    base = check ? [0.55, 0.5, 0.45] : [0.42, 0.38, 0.34];
  } else if (best.ny === -1) {
    base = [0.62, 0.62, 0.64];
  } else {
    base = Math.floor(pz) % 2 === 0 ? [0.5, 0.36, 0.32] : [0.45, 0.32, 0.29];
  }

  // Lambert from a ceiling light plus ambient.
  const lx = 0 - px;
  const ly = 1.5 - py;
  const lz = 2.5 - pz;
  const ll = Math.hypot(lx, ly, lz);
  const diffuse = Math.max(0, (best.nx * lx + best.ny * ly + best.nz * lz) / ll);
  const shade = 0.35 + 0.75 * diffuse * Math.min(1, 6 / ll);
  best.r = base[0] * shade;
  best.g = base[1] * shade;
  best.b = base[2] * shade;
  return best;
}

export class SyntheticScene {
  readonly canvas: OffscreenCanvas;
  private ctx: OffscreenCanvasRenderingContext2D;
  private image: ImageData;
  readonly depth: Float32Array;
  private readonly tanX: number;

  constructor(
    readonly width: number,
    readonly height: number,
    readonly depthWidth: number,
    readonly depthHeight: number,
    fovDegrees = SCENE_HFOV,
  ) {
    // OffscreenCanvas so the scene can render inside a worker (synthetic.worker.ts).
    this.canvas = new OffscreenCanvas(width, height);
    this.ctx = this.canvas.getContext('2d')!;
    this.image = this.ctx.createImageData(width, height);
    this.depth = new Float32Array(depthWidth * depthHeight);
    this.tanX = Math.tan((fovDegrees * Math.PI) / 360);
  }

  private ray(px: number, py: number, w: number, h: number): [number, number, number] {
    return sceneRay(px, py, w, h, this.tanX);
  }

  /** Render the room at `time` seconds into the canvas and the exact depth map (metres, top row first). */
  render(time: number): void {
    const spheres = spheresAt(time);
    const data = this.image.data;
    for (let py = 0; py < this.height; py++) {
      for (let px = 0; px < this.width; px++) {
        const [dx, dy, dz] = this.ray(px, py, this.width, this.height);
        const hit = trace(dx, dy, dz, time, spheres, true);
        const i = (py * this.width + px) * 4;
        data[i] = Math.min(255, hit.r * 255);
        data[i + 1] = Math.min(255, hit.g * 255);
        data[i + 2] = Math.min(255, hit.b * 255);
        data[i + 3] = 255;
      }
    }
    this.ctx.putImageData(this.image, 0, 0);
    for (let py = 0; py < this.depthHeight; py++) {
      for (let px = 0; px < this.depthWidth; px++) {
        const [dx, dy, dz] = this.ray(px, py, this.depthWidth, this.depthHeight);
        this.depth[py * this.depthWidth + px] = trace(dx, dy, dz, time, spheres, false).t;
      }
    }
  }
}
