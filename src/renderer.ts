// WebGL2 renderer: a ring buffer of recent video frames (and the depth map
// that went with each), and a shader that shows every pixel as it was when its
// light left the scene.
//
// Conventions an editor must keep consistent (see AGENTS.md):
// - "k" is always "frames ago": k = 0 is the newest frame (layer `head`).
// - Colour frames are flipped on upload (UNPACK_FLIP_Y), so uv.y = 0 is the
//   bottom of the picture. Depth maps are uploaded top row first and NOT
//   flipped, so depthAt() samples at 1 - uv.y. Change one, change the other.
// - Depth is in metres (half floats). Radial velocity > 0 means receding.
// - The colour maths here is mirrored in physics.ts (dopplerShift, spectralRgb)
//   so it can be unit-tested. Change both together.
import { REST_INVERSE, RETARDED_THICKNESS_M, type Vec3 } from './physics';

export interface RenderParams {
  invSpeed: number; // 1 / c in s/m; 0 = real light
  frameDt: number; // seconds between buffered frames
  mode: 0 | 1 | 2; // 0 scene, 1 time map, 2 depth map
  doppler: boolean;
  ghost: boolean;
  beaming: number;
  split: boolean;
  mirror: boolean;
  timeMapSeconds: number; // delay shown as the top of the time-map colour scale
  flashAge: number; // seconds since the flash left the camera (Infinity = no flash)
  depthScale: number; // multiplies every stored depth at render time (face auto-scale; 1 = as stored)
  velocitySeconds: number; // time span of the depth difference that gives radial velocity
  deadZone: number; // radial speeds below this (m/s) count as depth-model noise
  boost: Vec3; // traveller velocity: x right, y up, z into scene, m/s
  hfovDegrees: number;
}

// Fullscreen triangle generated from gl_VertexID: no vertex buffers needed.
const VERT = `#version 300 es
out vec2 vUv;
void main() {
  vec2 p = vec2(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0);
  vUv = p * 0.5 + 0.5;
  gl_Position = vec4(p, 0.0, 1.0);
}`;

// Copies a 2D texture into one layer of the frame array (via an FBO), because
// texSubImage3D can't take a <video> with a resize in one step.
const BLIT = `#version 300 es
precision highp float;
uniform sampler2D uSrc;
in vec2 vUv;
out vec4 outColor;
void main() { outColor = texture(uSrc, vUv); }`;

// Joint bilateral upsample (Kopf et al. 2007): the depth model's low-resolution
// map is resampled to the colour frame's resolution, each output pixel taking a
// weighted mean of the nearest 4x4 depth texels, weighted by distance and by
// how close each texel's colour is to this pixel's colour. Depth edges then
// snap to the colour edges instead of showing the low-resolution staircase.
// Output keeps the depth convention: row 0 is the TOP of the picture.
const UPSAMPLE = `#version 300 es
precision highp float;
uniform sampler2D uLow;    // R16F depth in metres, top row first
uniform sampler2D uGuide;  // the colour frame just uploaded (flipped: v = 0 is the bottom)
in vec2 vUv;
out vec4 outColor;
void main() {
  ivec2 size = textureSize(uLow, 0);
  vec2 lowSize = vec2(size);
  vec3 centre = texture(uGuide, vec2(vUv.x, 1.0 - vUv.y)).rgb;
  vec2 p = vUv * lowSize - 0.5;
  vec2 base = floor(p);
  float sumW = 0.0;
  float sumD = 0.0;
  for (int j = -1; j <= 2; j++) {
    for (int i = -1; i <= 2; i++) {
      vec2 q = base + vec2(float(i), float(j));
      ivec2 qi = clamp(ivec2(q), ivec2(0), size - 1);
      vec2 quv = (vec2(qi) + 0.5) / lowSize;
      float d = texelFetch(uLow, qi, 0).r;
      vec3 c = texture(uGuide, vec2(quv.x, 1.0 - quv.y)).rgb;
      vec2 off = q - p;
      vec3 dc = c - centre;
      float w = exp(-0.5 * dot(off, off) - dot(dc, dc) * 50.0) + 1e-5; // sigma 1 texel, 0.1 in colour
      sumW += w;
      sumD += w * d;
    }
  }
  outColor = vec4(sumD / sumW, 0.0, 0.0, 1.0);
}`;

const MAIN = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2DArray;

uniform sampler2DArray uFrames;   // RGBA8 colour history, one layer per frame
uniform sampler2DArray uDepths;   // R16F depth history in metres, same layers
uniform int uHead;                // layer holding the newest frame
uniform int uCount;               // how many layers are filled (<= uLayers)
uniform int uLayers;              // ring size
uniform float uDt;                // seconds between stored frames
uniform float uInvC;              // 1 / speed of light in s/m (0 = real light)
uniform int uMode;                // 0 picture, 1 time map, 2 depth map
uniform float uDoppler;           // 1 = apply Doppler colour
uniform float uGhost;             // 1 = outline the newest depth over the delayed picture
uniform float uBeaming;           // exponent of the brightness change (1/s)^b
uniform mat3 uRestInv;            // RGB -> weights of the three rest primaries
uniform float uVelFrames;         // frames between the two depths used for velocity
uniform vec2 uScale;              // cover-fit crop of the picture
uniform float uMirror;            // 1 = flip horizontally (selfie view)
uniform float uSplit;             // 1 = left half shows real light
uniform float uTimeMapSeconds;    // delay at the top of the time-map colour scale
uniform vec2 uDepthTexel;         // size of one depth-model texel in uv (before upsampling)
uniform float uFlashAge;          // seconds since a flash left the camera (large = none)
uniform float uDepthScale;        // applied at render time, so changing it never looks like motion
uniform float uDeadZone;          // m/s of radial speed ignored as depth-model noise
uniform sampler2D uNoise;         // per-pixel depth jitter (m/s at scale 1), top row first
uniform vec3 uBoost;
uniform vec2 uTanHalf;            // half-FOV tangents after the displayed cover crop

in vec2 vUv;
out vec4 outColor;

float gMaxK; // oldest available "frames ago" (uCount - 1)

// Ring-buffer layer for the frame captured k frames before the newest.
float layerOf(float k) {
  int i = uHead - int(k + 0.5);
  if (i < 0) i += uLayers;
  return float(i);
}

// Depth rows are uploaded top-first; frames were flipped on upload.
float depthAt(vec2 uv, float k) {
  return texture(uDepths, vec3(uv.x, 1.0 - uv.y, layerOf(k))).r * uDepthScale;
}

// Rate of change of depth (m/s) at the moment the light we show left, from
// two depth maps uVelFrames apart.
float velAt(vec2 uv, float k) {
  float span = min(uVelFrames, gMaxK - k);
  if (span < 1.0) return 0.0;
  float now = depthAt(uv, k);
  float before = depthAt(uv, k + span);
  return (now - before) / (span * uDt); // + = moving away
}

// Silhouettes of things moving sideways give wild depth changes that aren't
// motion towards or away from us. There only a minority of nearby samples
// jump, while inside a genuinely approaching object they all agree, so take
// the median of five.
float radialVelocity(vec2 uv, float k) {
  vec2 o = uDepthTexel * 3.0;
  float v[5] = float[5](
    velAt(uv, k),
    velAt(uv + vec2(o.x, 0.0), k), velAt(uv - vec2(o.x, 0.0), k),
    velAt(uv + vec2(0.0, o.y), k), velAt(uv - vec2(0.0, o.y), k));
  for (int i = 0; i < 4; i++)
    for (int j = 0; j < 4 - i; j++)
      if (v[j] > v[j + 1]) { float t = v[j]; v[j] = v[j + 1]; v[j + 1] = t; }
  float m = v[2];
  // Ignore depth-model jitter: everywhere below uDeadZone, and more where this pixel's depth keeps flickering.
  float local = 2.0 * texture(uNoise, vec2(uv.x, 1.0 - uv.y)).r * uDepthScale;
  return sign(m) * max(abs(m) - max(uDeadZone, local), 0.0);
}

// Wyman, Sloan & Shirley (2013) piecewise-Gaussian fit to the CIE 1931 observer.
float lobe(float x, float mu, float s1, float s2) {
  float t = (x - mu) / (x < mu ? s1 : s2);
  return exp(-0.5 * t * t);
}

// Shifted wavelengths are folded smoothly into the visible band (415-685 nm)
// so extreme shifts read as deep violet or deep red instead of going black.
vec3 spectral(float lambda) {
  float l = 550.0 + 135.0 * tanh((lambda - 550.0) / 135.0);
  vec3 xyz = vec3(
    1.056 * lobe(l, 599.8, 37.9, 31.0) + 0.362 * lobe(l, 442.0, 16.0, 26.7) - 0.065 * lobe(l, 501.1, 20.4, 26.2),
    0.821 * lobe(l, 568.8, 46.9, 40.5) + 0.286 * lobe(l, 530.9, 16.3, 31.1),
    1.217 * lobe(l, 437.0, 11.8, 36.0) + 0.681 * lobe(l, 459.0, 26.0, 13.8));
  mat3 toRgb = mat3(3.2406, -0.9689, 0.0557, -1.5372, 1.8758, -0.2040, -0.4986, 0.0415, 1.0570);
  return toRgb * xyz;
}

vec3 toLinear(vec3 c) { return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }
vec3 toSrgb(vec3 c) { return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }

vec3 turbo(float x) {
  const vec4 kr = vec4(0.13572138, 4.61539260, -42.66032258, 132.13108234);
  const vec4 kg = vec4(0.09140261, 2.19418839, 4.84296658, -14.18503333);
  const vec4 kb = vec4(0.10667330, 12.64194608, -60.58204836, 110.36276771);
  const vec2 kr2 = vec2(-152.94239396, 59.28637943);
  const vec2 kg2 = vec2(4.27729857, 2.82956604);
  const vec2 kb2 = vec2(-89.90310912, 27.34824973);
  x = clamp(x, 0.0, 1.0);
  vec4 v4 = vec4(1.0, x, x * x, x * x * x);
  vec2 v2 = v4.zw * v4.z;
  return vec3(dot(v4, kr) + dot(v2, kr2), dot(v4, kg) + dot(v2, kg2), dot(v4, kb) + dot(v2, kb2));
}

void main() {
  vec2 uv = (vUv - 0.5) * uScale + 0.5;
  bool realSide = uSplit > 0.5 && vUv.x < 0.5;
  float invC = realSide ? 0.0 : uInvC;
  float boostFrequency = 1.0;
  vec3 boostBeta = uBoost * invC;
  float boost2 = dot(boostBeta, boostBeta);
  // Preserve the original UV operations when boost is zero.
  if (boost2 > 0.0) {
    if (boost2 > 0.81) { boostBeta *= 0.9 / sqrt(boost2); boost2 = 0.81; }
    vec3 nPrime = normalize(vec3((2.0 * vUv - 1.0) * uTanHalf, 1.0));
    float gamma = inversesqrt(1.0 - boost2);
    float projection = dot(nPrime, boostBeta);
    float denominator = gamma * (1.0 - projection);
    vec3 n = (nPrime + (((gamma - 1.0) * projection / boost2) - gamma) * boostBeta) / denominator;
    boostFrequency = 1.0 / denominator;
    uv = 0.5 + 0.5 * n.xy / max(n.z, 1e-6) / uTanHalf * uScale;
    if (n.z <= 0.0 || any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0)))) {
      float hatch = step(0.5, fract((gl_FragCoord.x + gl_FragCoord.y) / 12.0));
      outColor = vec4(vec3(0.025 + 0.015 * hatch), 1.0);
      return;
    }
  }
  if (uMirror > 0.5) uv.x = 1.0 - uv.x;

  gMaxK = float(max(uCount - 1, 0));
  float framesPerMetre = invC / uDt;

  // March from now into history and choose the first visible crossing. Starting
  // a fixed point on today's background can skip a near hand that has moved on.
  float z = depthAt(uv, 0.0);
  float k = 0.0;
  float wanted = 0.0;
  if (framesPerMetre > 0.0 && z > 0.0) {
    float previousK = 0.0;
    float previousG = z * framesPerMetre;
    float stepK = max(2.0, gMaxK / 96.0);
    bool found = false;
    for (int tap = 1; tap <= 96; tap++) {
      float currentK = min(float(tap) * stepK, gMaxK);
      float currentG = depthAt(uv, currentK) * framesPerMetre - currentK;
      // Reject a late jump to an object the photon has already passed. Share
      // the 0.3 m slab tolerance with the CPU reference, plus one march step.
      if (previousG > 0.0 && currentG <= 0.0 && currentG >= -(${RETARDED_THICKNESS_M.toFixed(1)} * framesPerMetre + stepK)) {
        float interpolated = previousK + (currentK - previousK) * previousG / (previousG - currentG);
        k = clamp(depthAt(uv, interpolated) * framesPerMetre, previousK, currentK);
        wanted = k;
        found = true;
        break;
      }
      previousK = currentK;
      previousG = currentG;
      if (currentK >= gMaxK) break;
    }
    if (!found) {
      // Preserve the old three-iteration result, including wanted and its
      // horizon fade, if the bounded march finds no plausible crossing.
      for (int i = 0; i < 3; i++) {
        k = min(z * framesPerMetre, gMaxK);
        z = depthAt(uv, k);
      }
      wanted = z * framesPerMetre;
      k = min(wanted, gMaxK);
    } else z = depthAt(uv, k);
  }

  float k0 = floor(k);
  vec3 c0 = texture(uFrames, vec3(uv, layerOf(k0))).rgb;
  vec3 c1 = texture(uFrames, vec3(uv, layerOf(min(k0 + 1.0, gMaxK)))).rgb;
  vec3 lin = toLinear(mix(c0, c1, k - k0));

  // Doppler: split the colour into three primaries, shift each primary's
  // wavelength by s, and recombine. At rest (s = 1) this is the identity.
  if (uDoppler > 0.5 && invC > 0.0) {
    float beta = clamp(radialVelocity(uv, k) * invC, -0.95, 0.95);
    float s = sqrt((1.0 + beta) / (1.0 - beta)) / boostFrequency;
    vec3 weights = uRestInv * lin;
    mat3 shifted = mat3(spectral(600.0 * s), spectral(545.0 * s), spectral(450.0 * s));
    vec3 moved = max(shifted * weights, 0.0);
    // Keep the original brightness (the fold above changes it), then apply beaming.
    const vec3 Y = vec3(0.2126, 0.7152, 0.0722);
    float keep = min(dot(lin, Y) / max(dot(moved, Y), 1e-4), 4.0);
    lin = moved * keep * pow(1.0 / s, uBeaming);
  }

  // Flash: a pulse of light left the camera uFlashAge seconds ago. It reached a
  // surface at distance z after z/c, and that moment's light took another z/c
  // to come back, so the lit band crawls outwards at c/2. With real light the
  // whole room lights at once (the split screen's left half shows this).
  if (uFlashAge < 60.0) {
    float sinceHit = uFlashAge - k * uDt - z * invC; // pulse age at the surface, at the moment shown
    float g = smoothstep(-0.08, 0.0, sinceHit) * exp(-max(sinceHit, 0.0) / 0.6);
    g *= mix(1.0, 1.0 / (1.0 + 0.08 * z * z), 0.4); // a flash fades with distance
    lin = lin * (1.0 + 4.0 * g) + g * 0.35 * vec3(1.0, 0.96, 0.88);
  }

  // Light older than our recording hasn't been captured: show it faded.
  if (wanted > gMaxK + 0.5) {
    float luma = dot(lin, vec3(0.2126, 0.7152, 0.0722));
    lin = mix(vec3(luma), lin, 0.3) * 0.45;
  }

  float peak = max(lin.r, max(lin.g, lin.b));
  if (peak > 1.0) lin *= (1.0 + log(peak)) / peak; // soft clip for beamed highlights

  vec3 col = toSrgb(clamp(lin, 0.0, 1.0));
  if (uMode == 1) {
    float luma = dot(col, vec3(0.299, 0.587, 0.114));
    col = mix(turbo(k * uDt / max(uTimeMapSeconds, 0.01)), vec3(luma), 0.3);
  } else if (uMode == 2) {
    col = turbo(1.0 - clamp((z - 0.3) / 7.0, 0.0, 1.0));
  }

  if (uGhost > 0.5) {
    // Actual depth storage is colour-sized when upsampled, model-sized otherwise.
    vec2 offset = 1.5 / vec2(textureSize(uDepths, 0).xy);
    float newest = depthAt(uv, 0.0);
    float jump = max(max(abs(depthAt(uv + vec2(offset.x, 0.0), 0.0) - newest),
                         abs(depthAt(uv - vec2(offset.x, 0.0), 0.0) - newest)),
                     max(abs(depthAt(uv + vec2(0.0, offset.y), 0.0) - newest),
                         abs(depthAt(uv - vec2(0.0, offset.y), 0.0) - newest))) / max(newest, 1e-4);
    col = mix(col, vec3(1.0), 0.55 * smoothstep(0.12, 0.25, jump));
  }
  if (uSplit > 0.5 && abs(vUv.x - 0.5) < 0.0012) col = vec3(1.0);
  outColor = vec4(col, 1.0);
}`;

function compile(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader {
  const sh = gl.createShader(type)!;
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(`shader: ${gl.getShaderInfoLog(sh)}`);
  return sh;
}

function program(gl: WebGL2RenderingContext, frag: string): WebGLProgram {
  const p = gl.createProgram()!;
  gl.attachShader(p, compile(gl, gl.VERTEX_SHADER, VERT));
  gl.attachShader(p, compile(gl, gl.FRAGMENT_SHADER, frag));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(`link: ${gl.getProgramInfoLog(p)}`);
  return p;
}

/** Sizes of the GPU history. Colour and depth may differ in resolution. */
export interface BufferSpec {
  frameWidth: number;
  frameHeight: number;
  depthWidth: number;
  depthHeight: number;
  layers: number;
}

/**
 * Owns the GPU history and draws the slowed-light view.
 * Call pushFrame() once per captured frame and render() once per display frame;
 * they are independent, so a 30 fps camera still renders at 60 fps.
 */
export class Renderer {
  readonly gl: WebGL2RenderingContext;
  private blitProg: WebGLProgram;
  private mainProg: WebGLProgram;
  private upsampleProg: WebGLProgram | null = null;
  private src: WebGLTexture;
  private lowDepth: WebGLTexture | null = null;
  private noise: WebGLTexture;
  private frames: WebGLTexture;
  private depths: WebGLTexture;
  private fbo: WebGLFramebuffer;
  private uniforms = new Map<string, WebGLUniformLocation | null>();
  private head = -1; // layer of the newest frame
  private pendingDepth: Uint16Array | null = null;
  count = 0; // filled layers; grows to spec.layers then stays

  /** True when depth is stored upsampled to the colour resolution (needs R16F render targets). */
  readonly upsampled: boolean;

  constructor(private canvas: HTMLCanvasElement, readonly spec: BufferSpec, upsample = true) {
    const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, preserveDrawingBuffer: false });
    if (!gl) throw new Error('This browser has no WebGL2.');
    this.gl = gl;
    const canRenderHalf = gl.getExtension('EXT_color_buffer_float') != null; // makes R16F colour-renderable
    this.blitProg = program(gl, BLIT);
    this.mainProg = program(gl, MAIN);
    gl.bindVertexArray(gl.createVertexArray());

    this.src = this.makeTexture(gl.TEXTURE_2D);
    this.frames = this.makeTexture(gl.TEXTURE_2D_ARRAY);
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.RGBA8, spec.frameWidth, spec.frameHeight, spec.layers);
    this.fbo = gl.createFramebuffer()!;

    this.noise = this.makeTexture(gl.TEXTURE_2D);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.R16F, spec.depthWidth, spec.depthHeight); // zeros until setNoise()

    this.upsampled = upsample && canRenderHalf;
    const [dw, dh] = this.upsampled ? [spec.frameWidth, spec.frameHeight] : [spec.depthWidth, spec.depthHeight];
    this.depths = this.makeTexture(gl.TEXTURE_2D_ARRAY);
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.R16F, dw, dh, spec.layers);
    if (this.upsampled) {
      this.upsampleProg = program(gl, UPSAMPLE);
      this.lowDepth = this.makeTexture(gl.TEXTURE_2D);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.R16F, spec.depthWidth, spec.depthHeight);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
      gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, this.depths, 0, 0);
      const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      if (!ok) throw new Error('This GPU cannot render half-float depth; reload with ?upsample=0.');
    }
  }

  private makeTexture(target: number): WebGLTexture {
    const gl = this.gl;
    const t = gl.createTexture()!;
    gl.bindTexture(target, t);
    gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(target, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(target, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }

  /** Seconds of history the buffer holds at `frameDt` per frame. */
  bufferSeconds(frameDt: number): number {
    return Math.max(0, this.count - 1) * frameDt;
  }

  /** Old layers remain allocated, but are no longer addressable as history. */
  reset(): void {
    this.head = -1;
    this.count = 0;
    this.pendingDepth = null;
  }

  /** Seed all depth history with one real map, preserving the colour history. */
  fillDepth(depthHalf: Uint16Array): void {
    if (depthHalf.length !== this.spec.depthWidth * this.spec.depthHeight) throw new Error('Wrong depth map size.');
    // A restored renderer may not have a colour guide yet. Fill immediately
    // after its first colour upload rather than sample an incomplete texture.
    if (this.count === 0) { this.pendingDepth = depthHalf.slice(); return; }
    this.storeDepth(depthHalf, 0, this.spec.layers);
  }

  /** Store the newest frame and the depth map (metres, half floats, top row first) that goes with it. */
  pushFrame(source: TexImageSource, depthHalf: Uint16Array): void {
    const gl = this.gl;
    const { frameWidth, frameHeight, depthWidth, depthHeight, layers } = this.spec;
    this.head = (this.head + 1) % layers;
    this.count = Math.min(this.count + 1, layers);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.src);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, this.frames, 0, this.head);
    gl.viewport(0, 0, frameWidth, frameHeight);
    gl.useProgram(this.blitProg);
    gl.uniform1i(gl.getUniformLocation(this.blitProg, 'uSrc'), 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);

    if (this.pendingDepth) {
      this.storeDepth(this.pendingDepth, 0, layers);
      this.pendingDepth = null;
    }
    this.storeDepth(depthHalf, this.head, 1);
  }

  private storeDepth(depthHalf: Uint16Array, firstLayer: number, count: number): void {
    const gl = this.gl;
    const { frameWidth, frameHeight, depthWidth, depthHeight } = this.spec;
    if (!this.upsampled) {
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.depths);
      for (let layer = firstLayer; layer < firstLayer + count; layer++) {
        gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, layer, depthWidth, depthHeight, 1, gl.RED, gl.HALF_FLOAT, depthHalf);
      }
      gl.activeTexture(gl.TEXTURE0);
      return;
    }
    // Upload the model's depth, then upsample it into this layer, guided by the colour frame still bound in this.src.
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.lowDepth);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, depthWidth, depthHeight, gl.RED, gl.HALF_FLOAT, depthHalf);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.src);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.viewport(0, 0, frameWidth, frameHeight);
    gl.useProgram(this.upsampleProg);
    gl.uniform1i(gl.getUniformLocation(this.upsampleProg!, 'uGuide'), 0);
    gl.uniform1i(gl.getUniformLocation(this.upsampleProg!, 'uLow'), 1);
    for (let layer = firstLayer; layer < firstLayer + count; layer++) {
      gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, this.depths, 0, layer);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  /** Per-pixel depth jitter in m/s (half floats, top row first, depth-model resolution). */
  setNoise(noiseHalf: Uint16Array): void {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.noise);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, this.spec.depthWidth, this.spec.depthHeight, gl.RED, gl.HALF_FLOAT, noiseHalf);
    gl.activeTexture(gl.TEXTURE0);
  }

  private u(name: string): WebGLUniformLocation | null {
    if (!this.uniforms.has(name)) this.uniforms.set(name, this.gl.getUniformLocation(this.mainProg, name));
    return this.uniforms.get(name)!;
  }

  render(p: RenderParams): void {
    const gl = this.gl;
    const dpr = Math.min(window.devicePixelRatio || 1, 1);
    const w = Math.round(this.canvas.clientWidth * dpr);
    const h = Math.round(this.canvas.clientHeight * dpr);
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    if (this.count === 0) return;

    // Cover the screen, cropping the video rather than letterboxing it.
    const screenAspect = w / h;
    const imageAspect = this.spec.frameWidth / this.spec.frameHeight;
    const scale = screenAspect > imageAspect ? [1, imageAspect / screenAspect] : [screenAspect / imageAspect, 1];

    gl.viewport(0, 0, w, h);
    gl.useProgram(this.mainProg);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.frames);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.depths);
    gl.uniform1i(this.u('uFrames'), 0);
    gl.uniform1i(this.u('uDepths'), 1);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.noise);
    gl.uniform1i(this.u('uNoise'), 2);
    gl.uniform1i(this.u('uHead'), this.head);
    gl.uniform1i(this.u('uCount'), this.count);
    gl.uniform1i(this.u('uLayers'), this.spec.layers);
    gl.uniform1f(this.u('uDt'), p.frameDt);
    gl.uniform1f(this.u('uInvC'), p.invSpeed);
    gl.uniform1i(this.u('uMode'), p.mode);
    gl.uniform1f(this.u('uDoppler'), p.doppler ? 1 : 0);
    gl.uniform1f(this.u('uGhost'), p.ghost ? 1 : 0);
    gl.uniform1f(this.u('uBeaming'), p.beaming);
    gl.uniformMatrix3fv(this.u('uRestInv'), false, REST_INVERSE);
    // Shorter spans are noisier, longer ones smear motion.
    gl.uniform1f(this.u('uVelFrames'), Math.max(2, Math.round(p.velocitySeconds / p.frameDt)));
    gl.uniform1f(this.u('uDepthScale'), p.depthScale);
    gl.uniform1f(this.u('uDeadZone'), p.deadZone);
    gl.uniform3f(this.u('uBoost'), p.boost[0], p.boost[1], p.boost[2]);
    const tanX = Math.tan(p.hfovDegrees * Math.PI / 360);
    gl.uniform2f(this.u('uTanHalf'), tanX * scale[0], tanX / imageAspect * scale[1]);
    gl.uniform2f(this.u('uScale'), scale[0], scale[1]);
    gl.uniform1f(this.u('uMirror'), p.mirror ? 1 : 0);
    gl.uniform1f(this.u('uSplit'), p.split ? 1 : 0);
    gl.uniform1f(this.u('uTimeMapSeconds'), p.timeMapSeconds);
    gl.uniform2f(this.u('uDepthTexel'), 1 / this.spec.depthWidth, 1 / this.spec.depthHeight);
    gl.uniform1f(this.u('uFlashAge'), Number.isFinite(p.flashAge) ? p.flashAge : 1e6);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
}
