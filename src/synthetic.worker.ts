/// <reference lib="webworker" />
// Runs the test room's ray tracer (~29 ms a frame) off the main thread, so the
// page stays responsive and the render loop keeps its frame rate.
//
// Protocol: main sends one 'init'. The worker then renders on a fixed 30 fps
// simulation clock (frame n shows time n / 30 s, whatever the wall clock does)
// and posts one 'frame' per step: an ImageBitmap plus exact depth in metres,
// top row first. Main sends 'ack' after each frame, so at most two frames are in flight.
import { SyntheticScene } from './synthetic';

export type SceneIn =
  | { type: 'init'; width: number; height: number; depthWidth: number; depthHeight: number; fps: number }
  | { type: 'ack' };

export type SceneOut = { type: 'frame'; bitmap: ImageBitmap; depth: Float32Array; index: number };

let scene: SyntheticScene;
let fps = 30;
let frame = 0;
let inFlight = 0;
let next = 0;

const post = (msg: SceneOut, transfer: Transferable[]) => (self as DedicatedWorkerGlobalScope).postMessage(msg, transfer);

async function step(): Promise<void> {
  const now = performance.now();
  if (inFlight < 2 && now >= next) {
    scene.render(frame / fps);
    // WebGL ignores UNPACK_FLIP_Y for ImageBitmaps, so flip here to match the renderer's convention.
    const bitmap = await createImageBitmap(scene.canvas, { imageOrientation: 'flipY' });
    const depth = new Float32Array(scene.depth);
    post({ type: 'frame', bitmap, depth, index: frame }, [bitmap, depth.buffer]);
    inFlight++;
    frame++;
    next = Math.max(next + 1000 / fps, now - 200); // catch up a little, never spiral
  }
  setTimeout(() => void step(), Math.max(0, next - performance.now()));
}

self.onmessage = (e: MessageEvent<SceneIn>) => {
  const msg = e.data;
  if (msg.type === 'init') {
    fps = msg.fps;
    scene = new SyntheticScene(msg.width, msg.height, msg.depthWidth, msg.depthHeight);
    next = performance.now();
    void step();
  } else {
    inFlight = Math.max(0, inFlight - 1);
  }
};
