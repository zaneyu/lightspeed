// App wiring: start screen -> a source (camera + depth worker, or the test
// room) -> Renderer, plus the controls and a render loop.
//
// Data flow for the camera:
//   video frame --(every frame)--> Renderer.pushFrame(frame, latest depth)
//   video frame --(when worker idle)--> depth.worker --> DepthCalibrator
//     --> temporal smoothing --> half floats --> reused for every frame until
//     the next depth map arrives (depth runs slower than video).
import './style.css';
import {
  DepthCalibrator,
  alignAffine,
  SPEED_PRESETS,
  describe,
  depthInputWidth,
  faceDistance,
  faceDelayText,
  flightText,
  medianInBox,
  formatSpeed,
  lightDelay,
  quantile,
  sliderToSpeed,
  smoothInto,
  shouldUpdateScale,
  speedToSlider,
  toHalf,
  toHalfArray,
} from './physics';
import { Renderer, type RenderParams } from './renderer';
import type { SceneIn, SceneOut } from './synthetic.worker';
import type { WorkerOut } from './depth.worker';
import { FaceFinder } from './face';
import { Tour, type Source } from './tour';
import { localClipUrl, VideoClock } from './video-source';
import { ContextRecovery, DepthRecovery, reconnect } from './recovery';
import { DepthWarmup } from './depth-warmup';
import { DepthLag, depthLagFrames } from './depth-lag';
import { Flight } from './flight';
import { ClapInput, clapCaption } from './clap';
import { OutsideOrbit, type OutsideState } from './outside';
import { SCENE_HFOV } from './synthetic';
import { screenToUv, turboCss } from './time-map';

// History length. GPU memory: 180 layers x (640x360 RGBA8 + 392x224 R16F) is about 200 MB.
const BUFFER_SECONDS = 6;
const NOMINAL_FPS = 30;
const LAYERS = BUFFER_SECONDS * NOMINAL_FPS;
// Temporal smoothing of the camera's depth maps (1 = none). Lower is steadier but lags.
const DEPTH_SMOOTHING = 0.5;
// Radial velocity comes from depth this many seconds apart. Depth arrives at ~10 fps,
// so this spans several depth maps rather than one jump between two.
const VELOCITY_SECONDS = 0.35;

// With nobody touching the laptop for this long, the guided demo starts on a loop.
const ATTRACT_AFTER_MS = 45_000;
// Horizontal field of view of the webcam, for the face-distance estimate.
// MacBook FaceTime HD cameras are roughly 65-68 degrees; override with ?fov=.
const params = new URLSearchParams(location.search);
const CAMERA_HFOV = Number(params.get('fov')) || 66;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const view = $<HTMLCanvasElement>('view');
const start = $<HTMLElement>('start');
const startTourButton = $<HTMLButtonElement>('start-tour');
const hud = $<HTMLElement>('hud');
const dial = $<HTMLInputElement>('dial');
const speedEl = $<HTMLElement>('speed');
const unitEl = $<HTMLElement>('unit');
const captionEl = $<HTMLElement>('caption');
const faceDelayEl = $<HTMLElement>('face-delay');
const flightEl = $<HTMLElement>('flight-readout');
const clapCaptionEl = $<HTMLElement>('clap-caption');
const outsideEl = $<HTMLElement>('outside-view');
const statsEl = $<HTMLElement>('stats');
const statusEl = $<HTMLElement>('status');
const presetsEl = $<HTMLElement>('presets');
const calibrateEl = $<HTMLElement>('calibrate');
const nearInput = $<HTMLInputElement>('near');
const farInput = $<HTMLInputElement>('far');
const autoScaleInput = $<HTMLInputElement>('auto-scale');
const faceOut = $<HTMLElement>('face-out');
const timeLegend = $<HTMLElement>('time-legend');
const timeLegendMax = $<HTMLElement>('time-legend-max');
const pointerDelay = $<HTMLElement>('pointer-delay');
const timeLegendBar = document.querySelector<HTMLElement>('.time-legend-bar')!;

/** Everything the UI controls; read by the render loop every frame. */
const state = {
  speed: 1.4, // walking pace: at a crowded table the background is only 2-4 m away
  source: 'scene' as Source,
  flashAt: -Infinity, // performance.now() when the last flash left the camera
  frozenAt: null as number | null, // performance.now() when P stopped history capture
  frozenFrameDt: null as number | null, // preserve the frame clock captured at freeze time
  scale: 1, // depth scale from the face (1 = the sliders as set)
  faceMetres: NaN,
  faceSeenAt: -Infinity,
  depthNoise: 0, // typical apparent depth speed of still things (m/s), camera only
  doppler: true,
  ghost: false,
  clap: false,
  outside: false,
  outsideFull: false,
  medianDepth: 3,
  split: false,
  mode: 0 as RenderParams['mode'],
  mirror: true,
  near: Number(nearInput.value),
  far: Number(farInput.value),
  frameDt: 1 / NOMINAL_FPS,
  farMetres: 3, // camera startup fallback until the first depth estimate arrives
  depthFps: 0,
  depthMs: NaN,
  depthLagSeconds: 0,
  renderFps: 0,
  device: '',
  imageAspect: 16 / 9,
};

let pointerDepth: Float32Array | null = null;
let pointerDepthWidth = 0;
let pointerDepthHeight = 0;
let pointerMovedAt = -Infinity;

const turboStops = Array.from({ length: 33 }, (_, i) => `${turboCss(i / 32)} ${i * (100 / 32)}%`).join(', ');
timeLegendBar.style.background = `linear-gradient(90deg, ${turboStops})`;
function updateTimeMapUi(now = performance.now()): void {
  const timeMapSeconds = Math.min(LAYERS * state.frameDt, Math.max(0.5, lightDelay(state.farMetres, state.speed)));
  timeLegendMax.textContent = `${timeMapSeconds.toFixed(1)} s`;
  const showLegend = state.mode === 1 && !tour.running;
  timeLegend.hidden = !showLegend;
  pointerDelay.hidden = !showLegend || now - pointerMovedAt >= 2000;
}

view.addEventListener('pointermove', event => {
  pointerMovedAt = performance.now();
  if (state.mode !== 1 || tour.running || !pointerDepth || !pointerDepthWidth || !pointerDepthHeight) {
    pointerDelay.hidden = true;
    return;
  }
  const rect = view.getBoundingClientRect();
  const { u, v } = screenToUv(event.clientX - rect.left, event.clientY - rect.top,
    { width: rect.width, height: rect.height }, state.imageAspect, state.mirror);
  const x = Math.min(pointerDepthWidth - 1, Math.max(0, Math.floor(u * pointerDepthWidth)));
  const y = Math.min(pointerDepthHeight - 1, Math.max(0, Math.floor(v * pointerDepthHeight)));
  const metres = pointerDepth[y * pointerDepthWidth + x] * (state.source === 'camera' ? state.scale : 1);
  const seconds = lightDelay(metres, state.speed);
  pointerDelay.textContent = `≈${seconds.toFixed(1)} s ago (${metres.toFixed(1)} m)`;
  pointerDelay.hidden = false;
});

let renderer: Renderer | null = null;
const flight = new Flight();
const flightKeys = new Set<string>();
const outsideOrbit = new OutsideOrbit();
let lastOutsideDepthAt = -Infinity;
let outsideDrag: { id: number; x: number; y: number } | null = null;
outsideEl.addEventListener('pointerdown', event => {
  event.preventDefault(); outsideOrbit.begin(performance.now());
  outsideDrag = { id: event.pointerId, x: event.clientX, y: event.clientY };
  outsideEl.setPointerCapture(event.pointerId);
});
outsideEl.addEventListener('pointermove', event => {
  if (!outsideDrag || outsideDrag.id !== event.pointerId) return;
  outsideOrbit.drag(event.clientX - outsideDrag.x, event.clientY - outsideDrag.y, performance.now());
  outsideDrag.x = event.clientX; outsideDrag.y = event.clientY;
});
for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) outsideEl.addEventListener(name, () => { outsideDrag = null; });

function outsideView(now: number): OutsideState | null {
  if (!state.outside) return null;
  const rect = outsideEl.getBoundingClientRect(), canvas = view.getBoundingClientRect();
  return { ...outsideOrbit.angles(now), focus: state.medianDepth, rect: [(rect.left - canvas.left) / canvas.width,
    (canvas.bottom - rect.bottom) / canvas.height, rect.width / canvas.width, rect.height / canvas.height] };
}
function noteOutsideDepth(depth: Float32Array, now: number): void {
  if (state.outside && now - lastOutsideDepthAt >= 500) {
    state.medianDepth = quantile(depth, 0.5) * state.scale; lastOutsideDepthAt = now;
  }
}
const depthWarmup = new DepthWarmup();
let graphicsStatus = '';
let cameraLost = false;
let sourceStatus = '';
let clapCaptionUntil = -Infinity;
const clapInput = new ClapInput(() => {
  flash();
  const now = performance.now();
  const text = clapCaption(now - state.faceSeenAt <= 2000 ? state.faceMetres : NaN, state.speed);
  clapCaptionEl.textContent = text || '';
  clapCaptionEl.hidden = text === null;
  clapCaptionUntil = now + 4000;
}, () => {
  setToggle('clap', false);
  showStatus('Microphone not allowed');
});
window.addEventListener('pagehide', () => setToggle('clap', false));
function showStatus(message = sourceStatus): void {
  sourceStatus = message;
  statusEl.textContent = graphicsStatus || (cameraLost
    ? 'Camera lost, reconnecting… (close other apps using the camera)' : sourceStatus);
}

// ---------- Controls ----------

// Preset labels sit under the dial at their own speeds (the dial is logarithmic).
const presetButtons = [...SPEED_PRESETS]
  .sort((a, b) => speedToSlider(a.speed) - speedToSlider(b.speed))
  .map((preset) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'preset';
    b.textContent = preset.label;
    b.style.left = `${speedToSlider(preset.speed) * 100}%`;
    b.title = `${Number.isFinite(preset.speed) ? `${preset.speed} m/s` : '299,792,458 m/s'} (key ${preset.key})`;
    b.addEventListener('click', () => setSpeed(preset.speed));
    presetsEl.append(b);
    return { preset, b };
  });

function setSpeed(speed: number): void {
  state.speed = speed;
  clapCaptionEl.hidden = true;
  dial.value = String(speedToSlider(speed));
  dial.setAttribute('aria-valuetext', Number.isFinite(speed) ? `${formatSpeed(speed)} metres per second` : 'real speed of light');
  for (const { preset, b } of presetButtons) b.setAttribute('aria-current', String(preset.speed === speed));
  updateReadout();
}

dial.addEventListener('input', () => setSpeed(sliderToSpeed(Number(dial.value))));

/** Toggles are <button data-toggle aria-pressed>. Time map and depth map are mutually exclusive. */
function setToggle(name: string, on: boolean): void {
  if (name === 'fly' && state.outside) return;
  const btn = document.querySelector<HTMLButtonElement>(`[data-toggle="${name}"]`);
  btn?.setAttribute('aria-pressed', String(on));
  if (name === 'doppler') state.doppler = on;
  if (name === 'ghost') state.ghost = on;
  if (name === 'fly') flight.toggle(on, performance.now());
  if (name === 'clap') {
    state.clap = on;
    if (!on) clapCaptionEl.hidden = true;
    void clapInput.setEnabled(on);
  }
  if (name === 'outside') {
    state.outside = on;
    if (!on) { state.outsideFull = false; outsideDrag = null; }
    else { flight.command(0, performance.now()); flightKeys.clear(); }
    const fly = document.querySelector<HTMLButtonElement>('[data-toggle="fly"]')!;
    fly.disabled = on;
    if (on) fly.setAttribute('aria-pressed', 'false');
    outsideEl.hidden = !on;
    outsideEl.classList.toggle('full', state.outsideFull);
    hud.classList.toggle('outside-active', on);
    hud.classList.toggle('outside-full', on && state.outsideFull);
  }
  if (name === 'split') state.split = on;
  if (name === 'mirror') state.mirror = on;
  if (name === 'timemap' || name === 'depth') {
    state.mode = on ? (name === 'timemap' ? 1 : 2) : 0;
    const other = name === 'timemap' ? 'depth' : 'timemap';
    document.querySelector(`[data-toggle="${other}"]`)?.setAttribute('aria-pressed', 'false');
    updateTimeMapUi();
  }
}

function toggle(name: string): void {
  const btn = document.querySelector<HTMLButtonElement>(`[data-toggle="${name}"]`);
  setToggle(name, btn?.getAttribute('aria-pressed') !== 'true');
}

function toggleCalibrate(): void {
  calibrateEl.hidden = !calibrateEl.hidden;
  document.querySelector('[data-action="calibrate"]')?.setAttribute('aria-expanded', String(!calibrateEl.hidden));
}

function toggleFullscreen(): void {
  if (document.fullscreenElement) void document.exitFullscreen();
  else void document.documentElement.requestFullscreen();
}

function toggleQuiet(): void {
  hud.classList.toggle('quiet');
}

function flash(): void {
  state.flashAt = performance.now();
}

function toggleFreeze(): void {
  if (!renderer) return;
  if (state.frozenAt === null) {
    state.frozenAt = performance.now();
    state.frozenFrameDt = state.frameDt;
  }
  else {
    state.frozenAt = null;
    state.frozenFrameDt = null;
    renderer.reset();
  }
  updateReadout();
}

const tour = new Tour(
  {
    get source() {
      return state.source;
    },
    getSpeed: () => state.speed,
    setSpeed,
    flashSeconds: () => 2 * state.farMetres / state.speed,
    setView: ({ split, mode, doppler, ghost, boost, boostMs }) => {
      if (split !== undefined) setToggle('split', split);
      if (doppler !== undefined) setToggle('doppler', doppler);
      if (ghost !== undefined) setToggle('ghost', ghost);
      if (boost !== undefined && !state.outside) {
        flight.command(boost, performance.now(), boostMs);
        document.querySelector('[data-toggle="fly"]')?.setAttribute('aria-pressed', String(flight.enabled));
      }
      if (mode === 0) {
        setToggle('timemap', false);
        setToggle('depth', false);
      } else if (mode === 1) setToggle('timemap', true);
      else if (mode === 2) setToggle('depth', true);
    },
    flash,
  },
  $('tour'),
  (running) => hud.classList.toggle('touring', running),
);

function toggleTour(): void {
  if (state.outside) setToggle('outside', false);
  if (tour.running) tour.stop();
  else {
    if (state.frozenAt !== null) toggleFreeze();
    tour.start(false);
  }
}

// Attract mode: any key or click stops it and hands the controls back.
let lastInput = performance.now();
function noteInput(): void {
  lastInput = performance.now();
}
window.addEventListener('pointerdown', (event) => {
  noteInput();
  if (tour.running) {
    const keepView = event.target instanceof Element && Boolean(event.target.closest('[data-toggle="fly"], [data-toggle="ghost"]'));
    tour.stop(!keepView);
    if (keepView && flight.enabled) flight.takeOver(performance.now());
  }
}, { capture: true });
setInterval(() => {
  if (!hud.hidden && !state.outside && !tour.running && performance.now() - lastInput > ATTRACT_AFTER_MS) {
    if (state.frozenAt !== null) toggleFreeze();
    tour.start(true);
  }
}, 1000);

// Clicking the picture itself fires a flash.
view.addEventListener('click', flash);

document.querySelectorAll<HTMLButtonElement>('[data-toggle]').forEach((b) => b.addEventListener('click', () => toggle(b.dataset.toggle!)));
document.querySelector('[data-action="calibrate"]')!.addEventListener('click', toggleCalibrate);
document.querySelector('[data-action="fullscreen"]')!.addEventListener('click', toggleFullscreen);
document.querySelector('[data-action="hide"]')!.addEventListener('click', toggleQuiet);
document.querySelector('[data-action="flash"]')!.addEventListener('click', flash);
document.querySelector('[data-action="tour"]')!.addEventListener('click', toggleTour);

function syncCalibration(): void {
  state.near = Number(nearInput.value);
  state.far = Math.max(state.near + 0.5, Number(farInput.value));
  $('near-out').textContent = `${state.near.toFixed(2)} m`;
  $('far-out').textContent = `${state.far.toFixed(1)} m`;
}
autoScaleInput.addEventListener('change', () => {
  if (autoScaleInput.checked) return;
  state.scale = 1;
  state.faceMetres = NaN;
  faceOut.textContent = '';
});
nearInput.addEventListener('input', syncCalibration);
farInput.addEventListener('input', syncCalibration);
syncCalibration();

window.addEventListener('keydown', (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if (hud.hidden) {
    if (e.key.toLowerCase() === 'g' && !e.repeat && !startTourButton.disabled) {
      e.preventDefault();
      startTourButton.click();
    }
    return;
  }
  noteInput();
  if (e.key.toLowerCase() === 'g') return toggleTour();
  if (state.outside && ['v', 'i', 'j', 'k', 'l'].includes(e.key.toLowerCase())) return;
  if (tour.running) {
    const keepView = e.key.toLowerCase() === 'n' || flight.enabled && ['v', 'i', 'j', 'k', 'l'].includes(e.key.toLowerCase());
    tour.stop(!keepView);
    if (keepView && flight.enabled) flight.takeOver(performance.now());
    if (e.key === 'Escape') return;
  }
  const typingInRange = (e.target as HTMLElement).tagName === 'INPUT';
  if (flight.enabled && ['i', 'j', 'k', 'l'].includes(e.key.toLowerCase()) && !typingInRange) {
    e.preventDefault(); flightKeys.add(e.key.toLowerCase()); return;
  }
  if (e.key === ' ') {
    e.preventDefault(); // don't also press the focused button
    return flash();
  }
  const preset = SPEED_PRESETS.find((p) => p.key === e.key);
  if (preset) return setSpeed(preset.speed);
  switch (e.key.toLowerCase()) {
    case 'p': if (!e.repeat) return toggleFreeze(); return;
    case 'd': return toggle('doppler');
    case 's': return toggle('split');
    case 't': return toggle('timemap');
    case 'z': return toggle('depth');
    case 'm': return toggle('mirror');
    case 'n': return toggle('ghost');
    case 'v': return toggle('fly');
    case 'a': if (!e.repeat) return toggle('clap'); return;
    case 'o':
      if (e.repeat) return;
      if (e.shiftKey) { state.outsideFull = !state.outsideFull; return setToggle('outside', true); }
      return toggle('outside');
    case 'c': return toggleCalibrate();
    case 'f': return toggleFullscreen();
    case 'h': return toggleQuiet();
    case 'arrowleft':
    case 'arrowright':
      if (typingInRange) return;
      e.preventDefault();
      dial.value = String(Number(dial.value) + (e.key === 'ArrowLeft' ? -0.01 : 0.01));
      return setSpeed(sliderToSpeed(Number(dial.value)));
  }
});
window.addEventListener('keyup', e => flightKeys.delete(e.key.toLowerCase()));
window.addEventListener('blur', () => flightKeys.clear());
document.addEventListener('visibilitychange', () => { if (document.hidden) flightKeys.clear(); });

function updateReadout(): void {
  const long = !Number.isFinite(state.speed);
  speedEl.textContent = formatSpeed(state.speed);
  speedEl.classList.toggle('long', long);
  unitEl.textContent = 'm/s';
  const elapsed = state.frozenAt === null ? 0 : Math.max(0, (performance.now() - state.frozenAt) / 1000);
  let caption = state.frozenAt === null
    ? describe(state.speed, state.farMetres)
    : `The world stopped ${elapsed.toFixed(1)} s ago. Light from the back wall is still arriving for ${Math.max(0, lightDelay(state.farMetres, state.speed) - elapsed).toFixed(1)} s.`;
  // The buffer holds a fixed number of frames, so a slow camera remembers longer.
  const memory = LAYERS * state.frameDt;
  if (lightDelay(state.farMetres, state.speed) > memory) {
    caption += ` We only remember ${memory.toFixed(0)} seconds, so older light is shown faded.`;
  }
  captionEl.textContent = caption;
}

// ---------- Sources ----------

// ?upsample=0 turns off the colour-guided depth upsample, for comparison.
function makeRenderer(spec: ConstructorParameters<typeof Renderer>[1]): Renderer {
  return new Renderer(view, spec, params.get('upsample') !== '0');
}

function recoveringRenderer(spec: ConstructorParameters<typeof Renderer>[1], restored?: (r: Renderer) => void): ContextRecovery<Renderer> {
  return new ContextRecovery(view, () => makeRenderer(spec), r => {
    renderer = r;
    if (r) restored?.(r);
  }, message => { graphicsStatus = message; showStatus(); });
}

/**
 * Depth noise: how fast depth appears to change in the typical pixel. Most of a
 * table scene is still, so the median apparent speed is the model's jitter. The
 * Doppler dead zone sits above it, so still walls stay their own colour.
 */
function noteDepthNoise(prev: Float32Array, next: Float32Array, dt: number, perPixel: Float32Array): void {
  if (dt <= 0 || dt > 1) return;
  // Per pixel: a slow average (~3 s) of apparent speed, capped so a person
  // passing through barely raises it, while a patch that flickers all the time does.
  for (let i = 0; i < prev.length; i++) {
    const v = Math.min(0.8, Math.abs(next[i] - prev[i]) / dt);
    perPixel[i] += (v - perPixel[i]) * 0.03;
  }
  const stride = 7;
  const n = Math.floor(prev.length / stride);
  const speeds = new Float32Array(n);
  for (let i = 0; i < n; i++) speeds[i] = Math.abs(next[i * stride] - prev[i * stride]) / dt;
  speeds.sort();
  const typical = speeds[Math.floor(n * 0.5)] * state.scale;
  state.depthNoise += (typical - state.depthNoise) * 0.1;
}

/** Camera source: sets up the Renderer, the depth worker and a per-video-frame callback. */
async function startCamera(): Promise<void> {
  await runVideo(await cameraVideo());
}

async function cameraVideo(): Promise<HTMLVideoElement> {
  const stream = await navigator.mediaDevices.getUserMedia({
    video: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } },
    audio: false,
  });
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.srcObject = stream;
  try { await video.play(); }
  catch (error) { stream.getTracks().forEach(track => track.stop()); throw error; }
  return video;
}

/** File playback shares the exact camera depth/rendering pipeline. */
async function startClip(path: string): Promise<void> {
  const url = localClipUrl(path, location.href);
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.loop = true;
  video.src = url.href;
  await video.play();
  setToggle('mirror', false);
  await runVideo(video, decodeURIComponent(url.pathname.split('/').pop() || 'video'));
}

async function runVideo(video: HTMLVideoElement, clipName?: string): Promise<void> {
  const playing = clipName ? `Playing ${clipName} on a loop` : '';
  const clock = new VideoClock();
  let inferenceEpoch = 0;
  let sentAt = NaN;
  const depthLag = new DepthLag(DEPTH_SMOOTHING);
  state.depthLagSeconds = 0;
  depthWarmup.reset();

  const aspect = video.videoHeight / video.videoWidth;
  state.imageAspect = video.videoWidth / video.videoHeight;
  const depthWidth = depthInputWidth(params.get('depthw'));
  const depthHeight = Math.max(14, Math.round((depthWidth * aspect) / 14) * 14);
  const spec = {
    frameWidth: 640,
    frameHeight: Math.round((640 * aspect) / 2) * 2,
    depthWidth,
    depthHeight,
    layers: LAYERS,
  };

  const depthMetres = new Float32Array(depthWidth * depthHeight).fill(state.near);
  pointerDepth = depthMetres;
  pointerDepthWidth = depthWidth;
  pointerDepthHeight = depthHeight;
  const scratch = new Float32Array(depthWidth * depthHeight);
  const depthHalf = new Uint16Array(depthWidth * depthHeight).fill(toHalf(state.near));
  let calibrator = new DepthCalibrator(0.05); // slow: alignAffine already handles frame-to-frame flicker
  const steadyDisparity = new Float32Array(depthWidth * depthHeight);
  const noiseMap = new Float32Array(depthWidth * depthHeight);
  const noiseHalf = new Uint16Array(depthWidth * depthHeight);
  const graphics = recoveringRenderer(spec, r => r.setNoise(noiseHalf));
  let haveDepth = false;
  let lastDisparity: Float32Array | null = null;
  let finder: FaceFinder | null = null;
  let lastFaceAt = 0;
  let lastFaceSightingAt = 0;
  FaceFinder.create(new URL(import.meta.env.BASE_URL, location.href).href)
    .then((f) => (finder = f))
    .catch((err) => {
      autoScaleInput.checked = false;
      autoScaleInput.disabled = true;
      faceOut.textContent = `Face finder failed to load (${err instanceof Error ? err.message : err}). Use the sliders.`;
    });
  // Backpressure: only one inference in flight. Starts true until the model is ready.
  let busy = true;
  let captureTicket = 0;
  let lastDepthAt = 0;

  const base = new URL(import.meta.env.BASE_URL, location.href).href;
  showStatus(`${playing ? playing + '. ' : ''}Loading the depth model…`);
  const worker = new DepthRecovery(
    () => new Worker(new URL('./depth.worker.ts', import.meta.url), { type: 'module' }),
    { type: 'init', base, width: depthWidth, height: depthHeight },
    (msg: WorkerOut) => {
      if (msg.type === 'progress') {
        showStatus(`${playing ? playing + '. ' : ''}Loading the depth model: ${Math.round(msg.fraction * 100)}%`);
      } else if (msg.type === 'ready') {
        state.device = msg.device === 'webgpu' ? 'WebGPU' : 'CPU (WebAssembly)';
        showStatus(playing);
        busy = false;
      } else if (msg.type === 'depth') {
        busy = false;
        if (inferenceEpoch !== clock.epoch) return;
        const now = performance.now();
        depthLag.note(sentAt, now);
        sentAt = NaN;
        state.depthLagSeconds = depthLag.seconds;
        if (Number.isFinite(msg.ms) && msg.ms >= 0) {
          state.depthMs = Number.isFinite(state.depthMs) ? state.depthMs + (msg.ms - state.depthMs) * 0.2 : msg.ms;
        }
        const firstDepth = !haveDepth;
        // Cancel the model's whole-frame flicker against the previous (aligned) map.
        if (haveDepth) alignAffine(msg.data, steadyDisparity, msg.data);
        steadyDisparity.set(msg.data);
        lastDisparity = msg.data;
        // Stored at scale 1; the face scale is applied in the shader (see RenderParams.depthScale).
        calibrator.toMetres(msg.data, scratch, state.near, state.far);
        if (haveDepth) {
          if (lastDepthAt) {
            noteDepthNoise(depthMetres, scratch, (now - lastDepthAt) / 1000, noiseMap);
            toHalfArray(noiseMap, noiseHalf);
            graphics.current?.setNoise(noiseHalf);
          }
          smoothInto(depthMetres, scratch, DEPTH_SMOOTHING);
        } else depthMetres.set(scratch);
        haveDepth = true;
        toHalfArray(depthMetres, depthHalf);
        noteOutsideDepth(depthMetres, now);
        if (firstDepth) graphics.current?.fillDepth(depthHalf);
        depthWarmup.note(now);
        state.farMetres = quantile(depthMetres, 0.95) * state.scale;
        if (lastDepthAt) state.depthFps += (1000 / (now - lastDepthAt) - state.depthFps) * 0.2;
        lastDepthAt = now;
        busy = false;
      }
    }, (reason, retrying) => {
      captureTicket++;
      busy = true;
      lastDepthAt = 0;
      state.depthFps = 0;
      state.depthMs = NaN;
      resetDepthTiming();
      showStatus(retrying ? 'Depth model restarting…'
        : `Depth model failed: ${reason}. Keeping the last depth; reload or use the test room.`);
    });

  function resetDepthTiming(): void {
    sentAt = NaN;
    depthLag.reset();
    state.depthLagSeconds = 0;
  }

  function resetVideoHistory(): void {
    resetDepthTiming();
    graphics.current?.reset();
    haveDepth = false;
    lastDisparity = null;
    lastDepthAt = lastFaceAt = lastFaceSightingAt = 0;
    calibrator = new DepthCalibrator(0.05);
    steadyDisparity.fill(0);
    depthMetres.fill(state.near);
    pointerDelay.hidden = true;
    depthHalf.fill(toHalf(state.near));
    noiseMap.fill(0);
    noiseHalf.fill(0);
    graphics.current?.setNoise(noiseHalf);
    state.depthNoise = state.depthFps = 0;
    state.faceMetres = NaN;
    state.faceSeenAt = -Infinity;
    state.flashAt = -Infinity;
    depthWarmup.reset();
  }

  // Auto-scale: the depth model's metres are only relative. A face whose eyes are
  // N pixels apart is a known distance away, so stretch the whole map until the
  // face sits there. Only the overall scale changes; the sliders keep the shape.
  function updateScaleFromFace(face: ReturnType<FaceFinder['find']>, disparity: Float32Array, now: number): void {
    if (!face) return;
    const metres = faceDistance(face.eyeGapPx, video.videoWidth, CAMERA_HFOV);
    if (!Number.isFinite(metres) || metres < 0.2 || metres > 4) return;
    const update = shouldUpdateScale(state.faceMetres, metres, (now - lastFaceSightingAt) / 1000);
    state.faceMetres = metres;
    state.faceSeenAt = now;
    lastFaceSightingAt = now;
    if (!update) return;
    const d = medianInBox(disparity, depthWidth, depthHeight, face.box.x0, face.box.y0, face.box.x1, face.box.y1);
    const unscaled = calibrator.metresAt(d, state.near, state.far);
    if (!Number.isFinite(unscaled) || unscaled <= 0) return;
    const target = Math.min(5, Math.max(0.25, metres / unscaled));
    state.scale += (target - state.scale) * 0.05;
  }

  // requestVideoFrameCallback fires once per real camera frame; its mediaTime
  // gives the true frame interval, which sets how many seconds a layer is worth.
  const onFrame = (_now: number, meta: VideoFrameCallbackMetadata) => {
    // _now is the frame's presentation time in ms; it also timestamps face detection.
    const { wrapped, dt } = clock.observe(meta.mediaTime);
    if (wrapped) resetVideoHistory();
    if (dt !== null && dt > 1 / 120 && dt < 0.2) state.frameDt += (dt - state.frameDt) * 0.05;
    if (state.frozenAt === null) graphics.current?.pushFrame(video, depthHalf);
    if (finder && autoScaleInput.checked && lastDisparity && _now - lastFaceAt > 200) {
      lastFaceAt = _now;
      updateScaleFromFace(finder.find(video, _now), lastDisparity, _now);
    }
    if (!busy && worker.ready && !cameraLost) {
      busy = true;
      const epoch = clock.epoch;
      const generation = worker.generation;
      const ticket = ++captureTicket;
      createImageBitmap(video, { resizeWidth: depthWidth, resizeHeight: depthHeight, resizeQuality: 'medium' })
        .then((bitmap) => {
          if (ticket !== captureTicket || epoch !== clock.epoch) {
            bitmap.close();
            if (ticket === captureTicket) busy = !worker.ready;
            return;
          }
          inferenceEpoch = epoch;
          sentAt = performance.now();
          if (!worker.frame(bitmap, generation) && ticket === captureTicket) {
            sentAt = NaN;
            busy = !worker.ready;
          }
        })
        .catch(() => { if (ticket === captureTicket) busy = !worker.ready; });
    }
    if (!cameraLost) frameCallback = video.requestVideoFrameCallback(onFrame);
  };
  let frameCallback = video.requestVideoFrameCallback(onFrame);
  function watchCamera(): void {
    const stream = video.srcObject as MediaStream;
    const track = stream.getVideoTracks()[0];
    const lost = () => {
      if (cameraLost) return;
      cameraLost = true;
      video.cancelVideoFrameCallback(frameCallback);
      clock.reset(); // invalidate captures/inferences from the disconnected stream
      showStatus();
      reconnect(cameraVideo, next => {
        const previous = video;
        video = next;
        (previous.srcObject as MediaStream).getTracks().forEach(track => track.stop());
        cameraLost = false;
        resetVideoHistory();
        watchCamera();
        showStatus();
        if (!cameraLost) frameCallback = video.requestVideoFrameCallback(onFrame);
      });
    };
    track.addEventListener('ended', lost, { once: true });
    if (track.readyState === 'ended') lost();
  }
  if (!clipName) watchCamera();
}

/** Test-room source: a ray-traced room with exact depth, rendered in a worker on a fixed 30 fps simulation clock. */
function startScene(): void {
  const [fw, fh, dw, dh] = [480, 270, 192, 108];
  state.imageAspect = fw / fh;
  pointerDepthWidth = dw;
  pointerDepthHeight = dh;
  const graphics = recoveringRenderer({ frameWidth: 640, frameHeight: 360, depthWidth: dw, depthHeight: dh, layers: LAYERS });
  state.mirror = false;
  setToggle('mirror', false);
  state.device = 'exact (test room)';
  state.frameDt = 1 / NOMINAL_FPS;
  state.farMetres = 8;
  calibrateEl.hidden = true;
  document.querySelector<HTMLElement>('[data-action="calibrate"]')!.hidden = true;

  const depthHalf = new Uint16Array(dw * dh);
  const worker = new Worker(new URL('./synthetic.worker.ts', import.meta.url), { type: 'module' });
  let lastAt = 0;
  worker.onmessage = (e: MessageEvent<SceneOut>) => {
    const { bitmap, depth } = e.data;
    pointerDepth = depth;
    toHalfArray(depth, depthHalf);
    if (state.frozenAt === null) graphics.current?.pushFrame(bitmap, depthHalf);
    bitmap.close();
    worker.postMessage({ type: 'ack' } satisfies SceneIn);
    const now = performance.now();
    noteOutsideDepth(depth, now);
    if (lastAt) state.depthFps += (1000 / (now - lastAt) - state.depthFps) * 0.1;
    lastAt = now;
  };
  worker.postMessage({ type: 'init', width: fw, height: fh, depthWidth: dw, depthHeight: dh, fps: NOMINAL_FPS } satisfies SceneIn);
}

// ---------- Main loop ----------

// Render loop: one draw per display frame, DOM text updated ~2.5 times a second.
let lastFrame = performance.now();
let lastStats = 0;
let lastFaceDelayAt = -Infinity;
function loop(now: number): void {
  updateTimeMapUi(now);
  if (!state.clap || now >= clapCaptionUntil) clapCaptionEl.hidden = true;
  const dt = now - lastFrame;
  lastFrame = now;
  state.renderFps += (1000 / Math.max(1, dt) - state.renderFps) * 0.05;
  flight.update(now, state.speed, flightKeys);
  flightEl.hidden = !state.outside && !flight.active;
  if (state.outside || flight.active) {
    const text = state.outside ? 'Flight paused in outside view' : flightText(flight.velocity, state.speed);
    if (flightEl.textContent !== text) flightEl.textContent = text;
  }
  if (state.source !== 'camera' || now - state.faceSeenAt > 2000) faceDelayEl.hidden = true;
  else if (now - lastFaceDelayAt >= 500) {
    lastFaceDelayAt = now;
    const text = faceDelayText(state.faceMetres, state.speed);
    faceDelayEl.textContent = text || '';
    faceDelayEl.hidden = text === null;
  }
  if (renderer) {
    try { renderer.render({
      outside: outsideView(now),
      invSpeed: Number.isFinite(state.speed) ? 1 / state.speed : 0,
      frameDt: state.frozenAt === null ? state.frameDt : (state.frozenFrameDt ?? state.frameDt),
      depthLagFrames: depthLagFrames(state.depthLagSeconds, state.frozenAt === null ? state.frameDt : (state.frozenFrameDt ?? state.frameDt), state.source === 'camera' && params.get('lag') !== '0'),
      mode: state.mode,
      doppler: state.doppler,
      colourGate: params.get('gate') === '1',
      ghost: state.ghost,
      beaming: 1.5,
      split: state.split,
      mirror: state.mirror,
      timeMapSeconds: Math.min(LAYERS * state.frameDt, Math.max(0.5, lightDelay(state.farMetres, state.speed))),
      flashAge: (now - state.flashAt) / 1000,
      freezeFrames: state.frozenAt === null ? 0 : (now - state.frozenAt) / 1000 / (state.frozenFrameDt ?? state.frameDt),
      depthScale: state.scale,
      boost: flight.velocity,
      hfovDegrees: state.source === 'camera' ? CAMERA_HFOV : SCENE_HFOV,
      depthIsRange: state.source === 'scene',
      velocitySeconds: state.source === 'camera' ? VELOCITY_SECONDS : 0.2,
      // The test room's depth is exact; the camera's is noisy, so ignore speeds under ~2x the noise.
      deadZone: state.source === 'camera'
        ? depthWarmup.deadZone(now, Math.min(0.6, Math.max(0.12, 2 * state.depthNoise))) : 0.12,
    }); } catch (error) {
      if (!state.outside) throw error;
      setToggle('outside', false); console.error(error);
      showStatus('Outside view unavailable. Use the normal view.');
    }
    if (now - lastStats > 400) {
      lastStats = now;
      updateReadout();
      const memory = renderer.bufferSeconds(state.frameDt);
      statsEl.textContent = [
        `Depth ${Math.round(state.depthFps)} fps, ${state.device || 'loading'}${state.source === 'camera' && Number.isFinite(state.depthMs) ? `, ${Math.round(state.depthMs)} ms` : ''}`,
        `Memory ${memory.toFixed(1)} s`,
        `Picture ${Math.round(state.renderFps)} fps`,
        ...(state.source === 'camera' ? [`Depth noise ${state.depthNoise.toFixed(2)} m/s`] : []),
      ].join('\n');
      if (state.source === 'camera') {
        const scaleText = autoScaleInput.checked && Number.isFinite(state.faceMetres)
          ? `Face ${state.faceMetres.toFixed(2)} m away, depth scale ×${state.scale.toFixed(2)}`
          : autoScaleInput.checked ? 'Looking for a face to set the scale…' : '';
        if (faceOut.textContent !== scaleText && !autoScaleInput.disabled) faceOut.textContent = scaleText;
      }
    }
  }
  requestAnimationFrame(loop);
}

async function begin(source: 'camera' | 'scene', clip?: string): Promise<void> {
  const buttons = start.querySelectorAll<HTMLButtonElement>('button');
  buttons.forEach((b) => (b.disabled = true));
  $('start-error').textContent = '';
  state.source = source;
  try {
    if (clip) await startClip(clip);
    else if (source === 'camera') await startCamera();
    else startScene();
    start.hidden = true;
    hud.hidden = false;
    setSpeed(state.speed);
    requestAnimationFrame(loop);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    $('start-error').textContent =
      clip
        ? `The video didn't start (${message}). Check the clip path under public/clips/.`
        : source === 'camera'
        ? `The camera didn't start (${message}). Allow camera access in the browser, or use the test room.`
        : `The test room didn't start: ${message}`;
    buttons.forEach((b) => (b.disabled = false));
  }
}

$('use-camera').addEventListener('click', () => void begin('camera'));
$('use-scene').addEventListener('click', () => void begin('scene'));
startTourButton.addEventListener('click', () => {
  noteInput();
  void begin('scene').then(() => {
    if (!hud.hidden) toggleTour();
  });
});

// ?source=scene or ?source=camera skips the start screen (handy for agents and demos).
const requested = params.get('source');
const clip = params.get('video');
if (clip) void begin('camera', clip);
else if (requested === 'scene' || requested === 'camera') void begin(requested);
