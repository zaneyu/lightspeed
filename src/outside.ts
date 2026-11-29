import { HISTORY_GLSL } from './history-glsl';
import type { RenderParams } from './renderer';

export interface OutsideState { focus: number; yaw: number; pitch: number; rect: number[] }
const PITCH = 8 * Math.PI / 180;
const autoYaw = (at: number) => 25 * Math.PI / 180 * Math.sin(at * 2 * Math.PI / 12000);

export class OutsideOrbit {
  private at = -Infinity;
  private yaw = 0;
  private pitch = PITCH;
  angles(now: number): { yaw: number; pitch: number } {
    const t = Math.min(1, Math.max(0, (now - this.at - 5000) / 1000));
    const ease = t * t * (3 - 2 * t);
    return { yaw: this.yaw + (autoYaw(now) - this.yaw) * ease, pitch: this.pitch + (PITCH - this.pitch) * ease };
  }
  begin(now: number): void { const view = this.angles(now); this.yaw = view.yaw; this.pitch = view.pitch; this.at = now; }
  drag(dx: number, dy: number, now: number): void {
    this.yaw += dx * 0.005;
    this.pitch = Math.max(-0.7, Math.min(0.7, this.pitch - dy * 0.005));
    this.at = now;
  }
}

export function pinhole(hfov: number, aspect: number): number[] {
  const x = Math.tan(hfov * Math.PI / 360);
  return [x, x / aspect];
}

/** CPU reference for point backprojection; also places the camera frustum. */
export function backProject(uv: number[], depth: number, tan: number[], isRange: boolean): number[] {
  const ray = [(2 * uv[0] - 1) * tan[0], (2 * uv[1] - 1) * tan[1], 1];
  const scale = depth / (isRange ? Math.hypot(...ray) : 1);
  return ray.map(value => value * scale);
}

export function outsideCamera(focus: number, yaw: number, pitch: number) {
  const d = Number.isFinite(focus) ? Math.max(0.5, focus) : 3, r = Math.max(1, d) * 1.4;
  const sy = Math.sin(yaw), cy = Math.cos(yaw), sp = Math.sin(pitch), cp = Math.cos(pitch);
  return { eye: [r * sy * cp, r * sp, d - r * cy * cp],
    right: [cy, 0, sy], up: [-sy * sp, cp, cy * sp], forward: [-sy * cp, -sp, cy * cp] };
}

export function shellRadius(invSpeed: number, age: number): number {
  return invSpeed > 0 && Number.isFinite(invSpeed) && age >= 0 && age < 60 ? age / invSpeed : 0;
}

const VIEW = `
uniform vec3 uEye, uRight, uUp, uForward;
uniform vec2 uViewTan, uRawTan;
vec4 projectWorld(vec3 p) {
  vec3 q = p - uEye;
  float z = dot(q, uForward);
  return vec4(dot(q, uRight) / uViewTan.x, dot(q, uUp) / uViewTan.y,
    1.0010005 * z - 0.10005003, z); // near .05 m, far 100 m
}`;
const POINTS = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2DArray;
${HISTORY_GLSL}
${VIEW}
uniform sampler2D uPicture;
uniform vec2 uScale;
uniform float uMirror, uSplit, uPointSize, uDepthIsRange;
out vec3 vColour;
void main() {
  vec2 displayUv = (vec2(gl_VertexID % 256, gl_VertexID / 256) + 0.5) / vec2(256.0, 144.0);
  vec2 uv = (displayUv - 0.5) * uScale + 0.5;
  if (uMirror > 0.5) uv.x = 1.0 - uv.x;
  gMaxK = float(max(uCount - 1, 0));
  float invC = uSplit > 0.5 && displayUv.x < 0.5 ? 0.0 : uInvC;
  vec3 hit = retardedAt(uv, invC);
  float k = hit.x;
  float z = hit.z;
  vec2 o = uScale / vec2(256.0, 144.0);
  float jump = max(max(abs(depthAt(uv + vec2(o.x, 0.0), k) - z), abs(depthAt(uv - vec2(o.x, 0.0), k) - z)),
    max(abs(depthAt(uv + vec2(0.0, o.y), k) - z), abs(depthAt(uv - vec2(0.0, o.y), k) - z))) / max(z, 1e-4);
  if (z <= 0.0 || jump > 0.25) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); gl_PointSize = 1.0; vColour = vec3(0.0); return; }
  vec3 ray = vec3((2.0 * uv - 1.0) * uRawTan, 1.0);
  gl_Position = projectWorld(z * (uDepthIsRange > 0.5 ? normalize(ray) : ray));
  gl_PointSize = clamp(uPointSize / max(gl_Position.w, 0.05), 1.0, 12.0);
  vColour = texture(uPicture, displayUv).rgb;
}`;
const POINT_COLOUR = `#version 300 es
precision highp float;
in vec3 vColour;
out vec4 outColor;
void main() { if (length(gl_PointCoord - 0.5) > 0.5) discard; outColor = vec4(vColour, 1.0); }`;
const MARKER = `#version 300 es
precision highp float;
precision highp int;
${VIEW}
uniform int uKind;
uniform float uRadius;
uniform vec3 uFrustumCorner;
vec3 corner(int i) { return vec3(vec2(i == 1 || i == 2 ? 1.0 : -1.0, i >= 2 ? 1.0 : -1.0) * uFrustumCorner.xy, uFrustumCorner.z); }
void main() {
  vec3 p;
  if (uKind == 0) {
    int segment = gl_VertexID / 2;
    bool end = gl_VertexID % 2 == 1;
    p = segment < 4 ? (end ? corner(segment) : vec3(0.0)) : corner((segment - 4 + (end ? 1 : 0)) % 4);
  } else {
    int cell = gl_VertexID / 6, v = gl_VertexID % 6;
    vec2 o = vec2(v == 1 || v == 3 || v == 4 ? 1.0 : 0.0, v == 2 || v >= 4 ? 1.0 : 0.0);
    vec2 angle = (vec2(cell % 32, cell / 32) + o) / vec2(32.0, 16.0) * vec2(6.2831853, 3.14159265);
    p = uRadius * vec3(sin(angle.y) * cos(angle.x), cos(angle.y), sin(angle.y) * sin(angle.x));
  }
  gl_Position = projectWorld(p);
}`;
const TINT = `#version 300 es
precision highp float;
uniform vec4 uTint;
out vec4 outColor;
void main() { outColor = uTint; }`;

/** Allocated lazily only after O is enabled. MAIN remains a direct pass while off. */
export class OutsidePass {
  readonly texture: WebGLTexture;
  private fbo: WebGLFramebuffer;
  private points: WebGLProgram;
  private marker: WebGLProgram;
  private width = 0;
  private height = 0;
  private locations = new Map<WebGLProgram, Map<string, WebGLUniformLocation | null>>();
  constructor(private gl: WebGL2RenderingContext, makeProgram: (vertex: string, fragment: string) => WebGLProgram) {
    this.points = makeProgram(POINTS, POINT_COLOUR);
    this.marker = makeProgram(MARKER, TINT);
    this.texture = gl.createTexture()!;
    this.fbo = gl.createFramebuffer()!;
  }
  target(width: number, height: number): void {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    if (width !== this.width || height !== this.height) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.texture, 0);
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('Outside view framebuffer unavailable');
      this.width = width; this.height = height;
    }
  }
  private u(program: WebGLProgram, name: string) {
    let cache = this.locations.get(program);
    if (!cache) { cache = new Map(); this.locations.set(program, cache); }
    if (!cache.has(name)) cache.set(name, this.gl.getUniformLocation(program, name));
    return cache.get(name)!;
  }
  draw(p: RenderParams, head: number, count: number, layers: number, depths: WebGLTexture, scale: number[], aspect: number, dpr: number): void {
    const gl = this.gl, view = p.outside!;
    const [x, y, w, h] = view.rect.map((value, i) => Math.round(value * (i % 2 === 0 ? this.width : this.height)));
    if (w < 1 || h < 1) return;
    const camera = outsideCamera(view.focus, view.yaw, view.pitch), raw = pinhole(p.hfovDegrees, aspect);
    const bind = (program: WebGLProgram) => {
      gl.useProgram(program);
      for (const [name, vector] of Object.entries(camera)) gl.uniform3fv(this.u(program, 'u' + name[0].toUpperCase() + name.slice(1)), vector);
      gl.uniform2f(this.u(program, 'uViewTan'), Math.tan(Math.PI / 6) * w / h, Math.tan(Math.PI / 6));
      gl.uniform2f(this.u(program, 'uRawTan'), raw[0], raw[1]);
    };
    gl.viewport(x, y, w, h); gl.enable(gl.SCISSOR_TEST); gl.scissor(x, y, w, h);
    gl.clearColor(0.015, 0.02, 0.025, 1); gl.clearDepth(1); gl.depthMask(true);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT); gl.enable(gl.DEPTH_TEST);
    bind(this.points);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D_ARRAY, depths);
    gl.uniform1i(this.u(this.points, 'uPicture'), 0); gl.uniform1i(this.u(this.points, 'uDepths'), 1);
    for (const [name, value] of Object.entries({ uHead: head, uCount: count, uLayers: layers })) gl.uniform1i(this.u(this.points, name), value);
    for (const [name, value] of Object.entries({ uDt: p.frameDt, uInvC: p.invSpeed, uFreezeFrames: p.freezeFrames, uDepthScale: p.depthScale,
      uDepthLagFrames: p.depthLagFrames, uMirror: +p.mirror, uSplit: +p.split, uDepthIsRange: +p.depthIsRange,
      uPointSize: 2.5 * dpr * view.focus })) gl.uniform1f(this.u(this.points, name), value);
    gl.uniform2f(this.u(this.points, 'uScale'), scale[0], scale[1]);
    gl.drawArrays(gl.POINTS, 0, 256 * 144);
    bind(this.marker);
    gl.uniform3fv(this.u(this.marker, 'uFrustumCorner'), backProject([1, 1], 0.45, raw, false));
    gl.uniform1i(this.u(this.marker, 'uKind'), 0); gl.uniform4f(this.u(this.marker, 'uTint'), 1, 1, 1, 1);
    gl.drawArrays(gl.LINES, 0, 16);
    const radius = shellRadius(p.invSpeed, p.flashAge);
    if (radius > 0) {
      gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false);
      gl.uniform1i(this.u(this.marker, 'uKind'), 1); gl.uniform1f(this.u(this.marker, 'uRadius'), radius);
      gl.uniform4f(this.u(this.marker, 'uTint'), 0.3, 0.75, 1, 0.14); gl.drawArrays(gl.TRIANGLES, 0, 32 * 16 * 6);
    }
    gl.depthMask(true); gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST); gl.disable(gl.SCISSOR_TEST);
    gl.viewport(0, 0, this.width, this.height);
  }
}
