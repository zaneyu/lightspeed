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
  SPEED_PRESETS,
  describe,
  formatSpeed,
  lightDelay,
  quantile,
  sliderToSpeed,
  smoothInto,
  speedToSlider,
  toHalf,
  toHalfArray,
} from './physics';
import { Renderer, type RenderParams } from './renderer';
import { SyntheticScene } from './synthetic';
import type { WorkerIn, WorkerOut } from './depth.worker';

// History length. GPU memory: 180 layers x (640x360 RGBA8 + 392x224 R16F) is about 200 MB.
const BUFFER_SECONDS = 6;
const NOMINAL_FPS = 30;
const LAYERS = BUFFER_SECONDS * NOMINAL_FPS;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const view = $<HTMLCanvasElement>('view');
const start = $<HTMLElement>('start');
const hud = $<HTMLElement>('hud');
const dial = $<HTMLInputElement>('dial');
const speedEl = $<HTMLElement>('speed');
const unitEl = $<HTMLElement>('unit');
const captionEl = $<HTMLElement>('caption');
const statsEl = $<HTMLElement>('stats');
const statusEl = $<HTMLElement>('status');
const presetsEl = $<HTMLElement>('presets');
const calibrateEl = $<HTMLElement>('calibrate');
const nearInput = $<HTMLInputElement>('near');
const farInput = $<HTMLInputElement>('far');

/** Everything the UI controls; read by the render loop every frame. */
const state = {
  speed: 3,
  doppler: true,
  split: false,
  mode: 0 as RenderParams['mode'],
  mirror: true,
  near: Number(nearInput.value),
  far: Number(farInput.value),
  frameDt: 1 / NOMINAL_FPS,
  farMetres: 6, // 95th-percentile depth: "the back of the room" in the caption
  depthFps: 0,
  renderFps: 0,
  device: '',
};

let renderer: Renderer | null = null;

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
  dial.value = String(speedToSlider(speed));
  dial.setAttribute('aria-valuetext', Number.isFinite(speed) ? `${formatSpeed(speed)} metres per second` : 'real speed of light');
  for (const { preset, b } of presetButtons) b.setAttribute('aria-current', String(preset.speed === speed));
  updateReadout();
}

dial.addEventListener('input', () => setSpeed(sliderToSpeed(Number(dial.value))));

/** Toggles are <button data-toggle aria-pressed>. Time map and depth map are mutually exclusive. */
function setToggle(name: string, on: boolean): void {
  const btn = document.querySelector<HTMLButtonElement>(`[data-toggle="${name}"]`);
  btn?.setAttribute('aria-pressed', String(on));
  if (name === 'doppler') state.doppler = on;
  if (name === 'split') state.split = on;
  if (name === 'mirror') state.mirror = on;
  if (name === 'timemap' || name === 'depth') {
    state.mode = on ? (name === 'timemap' ? 1 : 2) : 0;
    const other = name === 'timemap' ? 'depth' : 'timemap';
    document.querySelector(`[data-toggle="${other}"]`)?.setAttribute('aria-pressed', 'false');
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

document.querySelectorAll<HTMLButtonElement>('[data-toggle]').forEach((b) => b.addEventListener('click', () => toggle(b.dataset.toggle!)));
document.querySelector('[data-action="calibrate"]')!.addEventListener('click', toggleCalibrate);
document.querySelector('[data-action="fullscreen"]')!.addEventListener('click', toggleFullscreen);
document.querySelector('[data-action="hide"]')!.addEventListener('click', toggleQuiet);

function syncCalibration(): void {
  state.near = Number(nearInput.value);
  state.far = Math.max(state.near + 0.5, Number(farInput.value));
  $('near-out').textContent = `${state.near.toFixed(2)} m`;
  $('far-out').textContent = `${state.far.toFixed(1)} m`;
}
nearInput.addEventListener('input', syncCalibration);
farInput.addEventListener('input', syncCalibration);
syncCalibration();

window.addEventListener('keydown', (e) => {
  if (hud.hidden || e.metaKey || e.ctrlKey || e.altKey) return;
  const typingInRange = (e.target as HTMLElement).tagName === 'INPUT';
  const preset = SPEED_PRESETS.find((p) => p.key === e.key);
  if (preset) return setSpeed(preset.speed);
  switch (e.key.toLowerCase()) {
    case 'd': return toggle('doppler');
    case 's': return toggle('split');
    case 't': return toggle('timemap');
    case 'z': return toggle('depth');
    case 'm': return toggle('mirror');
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

function updateReadout(): void {
  const long = !Number.isFinite(state.speed);
  speedEl.textContent = formatSpeed(state.speed);
  speedEl.classList.toggle('long', long);
  unitEl.textContent = 'm/s';
  let caption = describe(state.speed, state.farMetres);
  if (lightDelay(state.farMetres, state.speed) > BUFFER_SECONDS) {
    caption += ` We only remember ${BUFFER_SECONDS} seconds, so older light is shown faded.`;
  }
  captionEl.textContent = caption;
}

// ---------- Sources ----------

function makeRenderer(spec: ConstructorParameters<typeof Renderer>[1]): Renderer {
  return new Renderer(view, spec);
}

/** Camera source: sets up the Renderer, the depth worker and a per-video-frame callback. */
async function startCamera(): Promise<void> {
  const stream = await navigator.mediaDevices.getUserMedia({
    video: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } },
    audio: false,
  });
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.srcObject = stream;
  await video.play();

  const aspect = video.videoHeight / video.videoWidth;
  const depthWidth = 392; // a multiple of Depth Anything's 14-pixel patches
  const depthHeight = Math.max(14, Math.round((depthWidth * aspect) / 14) * 14);
  const r = makeRenderer({
    frameWidth: 640,
    frameHeight: Math.round((640 * aspect) / 2) * 2,
    depthWidth,
    depthHeight,
    layers: LAYERS,
  });
  renderer = r;

  const depthMetres = new Float32Array(depthWidth * depthHeight).fill(state.near);
  const scratch = new Float32Array(depthWidth * depthHeight);
  const depthHalf = new Uint16Array(depthWidth * depthHeight).fill(toHalf(state.near));
  const calibrator = new DepthCalibrator();
  let haveDepth = false;
  // Backpressure: only one inference in flight. Starts true until the model is ready.
  let busy = true;
  let lastDepthAt = 0;

  const worker = new Worker(new URL('./depth.worker.ts', import.meta.url), { type: 'module' });
  const base = new URL(import.meta.env.BASE_URL, location.href).href;
  worker.postMessage({ type: 'init', base, width: depthWidth, height: depthHeight } satisfies WorkerIn);
  statusEl.textContent = 'Loading the depth model…';

  worker.onmessage = (e: MessageEvent<WorkerOut>) => {
    const msg = e.data;
    if (msg.type === 'progress') {
      statusEl.textContent = `Loading the depth model: ${Math.round(msg.fraction * 100)}%`;
    } else if (msg.type === 'ready') {
      state.device = msg.device === 'webgpu' ? 'WebGPU' : 'CPU (WebAssembly)';
      statusEl.textContent = '';
      busy = false;
    } else if (msg.type === 'error') {
      statusEl.textContent = `Depth model failed: ${msg.message}. Showing the camera with flat depth; try the test room instead.`;
      busy = true;
    } else if (msg.type === 'depth') {
      calibrator.toMetres(msg.data, scratch, state.near, state.far);
      if (haveDepth) smoothInto(depthMetres, scratch, 0.6);
      else depthMetres.set(scratch);
      haveDepth = true;
      toHalfArray(depthMetres, depthHalf);
      state.farMetres = quantile(depthMetres, 0.95);
      const now = performance.now();
      if (lastDepthAt) state.depthFps += (1000 / (now - lastDepthAt) - state.depthFps) * 0.2;
      lastDepthAt = now;
      busy = false;
    }
  };

  // requestVideoFrameCallback fires once per real camera frame; its mediaTime
  // gives the true frame interval, which sets how many seconds a layer is worth.
  let lastMediaTime = -1;
  const onFrame = (_now: number, meta: VideoFrameCallbackMetadata) => {
    if (lastMediaTime >= 0) {
      const dt = meta.mediaTime - lastMediaTime;
      if (dt > 1 / 120 && dt < 0.2) state.frameDt += (dt - state.frameDt) * 0.05;
    }
    lastMediaTime = meta.mediaTime;
    r.pushFrame(video, depthHalf);
    if (!busy) {
      busy = true;
      createImageBitmap(video, { resizeWidth: depthWidth, resizeHeight: depthHeight, resizeQuality: 'medium' })
        .then((bitmap) => worker.postMessage({ type: 'frame', bitmap } satisfies WorkerIn, [bitmap]))
        .catch(() => (busy = false));
    }
    video.requestVideoFrameCallback(onFrame);
  };
  video.requestVideoFrameCallback(onFrame);
}

/** Test-room source: a ray-traced room with exact depth, on a fixed 30 fps simulation clock. */
function startScene(): void {
  const scene = new SyntheticScene(480, 270, 192, 108);
  const r = makeRenderer({ frameWidth: 640, frameHeight: 360, depthWidth: 192, depthHeight: 108, layers: LAYERS });
  renderer = r;
  state.mirror = false;
  setToggle('mirror', false);
  state.device = 'exact (test room)';
  state.frameDt = 1 / NOMINAL_FPS;
  calibrateEl.hidden = true;
  document.querySelector<HTMLElement>('[data-action="calibrate"]')!.hidden = true;

  const depthHalf = new Uint16Array(192 * 108);
  let frame = 0;
  let next = performance.now();
  const tick = () => {
    const now = performance.now();
    // Fixed 30 fps simulation clock; catch up at most a couple of frames.
    let steps = 0;
    while (now >= next && steps < 2) {
      scene.render(frame / NOMINAL_FPS);
      toHalfArray(scene.depth, depthHalf);
      r.pushFrame(scene.canvas, depthHalf);
      frame++;
      next += 1000 / NOMINAL_FPS;
      steps++;
    }
    if (now - next > 200) next = now;
    state.farMetres = 8;
    state.depthFps = NOMINAL_FPS;
    requestAnimationFrame(tick);
  };
  tick();
}

// ---------- Main loop ----------

// Render loop: one draw per display frame, DOM text updated ~2.5 times a second.
let lastFrame = performance.now();
let lastStats = 0;
function loop(now: number): void {
  const dt = now - lastFrame;
  lastFrame = now;
  state.renderFps += (1000 / Math.max(1, dt) - state.renderFps) * 0.05;
  if (renderer) {
    renderer.render({
      invSpeed: Number.isFinite(state.speed) ? 1 / state.speed : 0,
      frameDt: state.frameDt,
      mode: state.mode,
      doppler: state.doppler,
      beaming: 1.5,
      split: state.split,
      mirror: state.mirror,
      timeMapSeconds: Math.min(BUFFER_SECONDS, Math.max(0.5, lightDelay(state.farMetres, state.speed))),
    });
    if (now - lastStats > 400) {
      lastStats = now;
      updateReadout();
      const memory = renderer.bufferSeconds(state.frameDt);
      statsEl.textContent = [
        `Depth ${Math.round(state.depthFps)} fps, ${state.device || 'loading'}`,
        `Memory ${memory.toFixed(1)} of ${BUFFER_SECONDS} s`,
        `Picture ${Math.round(state.renderFps)} fps`,
      ].join('\n');
    }
  }
  requestAnimationFrame(loop);
}

async function begin(source: 'camera' | 'scene'): Promise<void> {
  const buttons = start.querySelectorAll<HTMLButtonElement>('button');
  buttons.forEach((b) => (b.disabled = true));
  $('start-error').textContent = '';
  try {
    if (source === 'camera') await startCamera();
    else startScene();
    start.hidden = true;
    hud.hidden = false;
    setSpeed(state.speed);
    requestAnimationFrame(loop);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    $('start-error').textContent =
      source === 'camera'
        ? `The camera didn't start (${message}). Allow camera access in the browser, or use the test room.`
        : `The test room didn't start: ${message}`;
    buttons.forEach((b) => (b.disabled = false));
  }
}

$('use-camera').addEventListener('click', () => void begin('camera'));
$('use-scene').addEventListener('click', () => void begin('scene'));

// ?source=scene or ?source=camera skips the start screen (handy for agents and demos).
const requested = new URLSearchParams(location.search).get('source');
if (requested === 'scene' || requested === 'camera') void begin(requested);
