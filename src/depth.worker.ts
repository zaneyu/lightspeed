/// <reference lib="webworker" />
// Runs Depth Anything V2 off the main thread so rendering stays at 60 fps.
//
// Protocol: main sends one 'init', waits for 'ready', then sends at most one
// 'frame' at a time (main.ts keeps a `busy` flag) and gets one 'depth' back.
// The output is RELATIVE DISPARITY (bigger = nearer, roughly 2-3 for indoor
// scenes), not metres: main.ts converts it with DepthCalibrator.
// Output size equals input size (width x height must be multiples of 14,
// the model's patch size).
import { AutoModel, Tensor, env, type PreTrainedModel } from '@huggingface/transformers';

export type WorkerIn =
  | { type: 'init'; base: string; width: number; height: number }
  | { type: 'frame'; bitmap: ImageBitmap };

export type WorkerOut =
  | { type: 'progress'; fraction: number }
  | { type: 'ready'; device: string }
  | { type: 'depth'; data: Float32Array; width: number; height: number; ms: number }
  | { type: 'error'; message: string };

declare const __ORT_VERSION__: string;

const MODEL_ID = 'onnx-community/depth-anything-v2-small';
const MEAN = [0.485, 0.456, 0.406];
const STD = [0.229, 0.224, 0.225];

let model: PreTrainedModel | null = null;
let width = 0;
let height = 0;
let canvas: OffscreenCanvas;
let ctx: OffscreenCanvasRenderingContext2D;
let input: Float32Array;

const post = (msg: WorkerOut, transfer: Transferable[] = []) => (self as DedicatedWorkerGlobalScope).postMessage(msg, transfer);

/** Load the model from `${base}models/` and the ONNX runtime from `${base}ort/`. */
async function init(base: string, w: number, h: number): Promise<void> {
  width = w;
  height = h;
  canvas = new OffscreenCanvas(w, h);
  ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  input = new Float32Array(3 * w * h);

  // The booth build serves everything locally (npm run assets) so it works
  // offline. The Cloudflare Pages build (npm run build:pages) can't host files
  // over 25 MiB, so it fetches the model from Hugging Face and the ONNX runtime
  // from jsDelivr instead.
  const remote = import.meta.env.VITE_REMOTE_ASSETS === '1';
  env.allowRemoteModels = remote;
  env.allowLocalModels = !remote;
  env.localModelPath = new URL('models/', base).href;
  const ortBase = remote ? `https://cdn.jsdelivr.net/npm/onnxruntime-web@${__ORT_VERSION__}/dist/` : new URL('ort/', base).href;
  const onnx = env.backends.onnx as { wasm?: { wasmPaths?: unknown } };
  if (onnx.wasm) {
    onnx.wasm.wasmPaths = {
      mjs: `${ortBase}ort-wasm-simd-threaded.asyncify.mjs`,
      wasm: `${ortBase}ort-wasm-simd-threaded.asyncify.wasm`,
    };
  }

  const progress_callback = (p: { status: string; progress?: number }) => {
    if (p.status === 'progress' && typeof p.progress === 'number') post({ type: 'progress', fraction: p.progress / 100 });
  };
  const hasWebGPU = 'gpu' in navigator && (await (navigator as Navigator & { gpu: { requestAdapter(): Promise<unknown> } }).gpu.requestAdapter()) != null;
  const device = hasWebGPU ? 'webgpu' : 'wasm';
  model = await AutoModel.from_pretrained(MODEL_ID, { device, dtype: 'fp16', progress_callback });
  post({ type: 'ready', device });
}

/** Normalise the frame (ImageNet mean/std, NCHW float32) and run the model. */
async function infer(bitmap: ImageBitmap): Promise<void> {
  if (!model) return;
  const t0 = performance.now();
  ctx.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();
  const px = ctx.getImageData(0, 0, width, height).data;
  const plane = width * height;
  for (let i = 0; i < plane; i++) {
    input[i] = (px[i * 4] / 255 - MEAN[0]) / STD[0];
    input[plane + i] = (px[i * 4 + 1] / 255 - MEAN[1]) / STD[1];
    input[2 * plane + i] = (px[i * 4 + 2] / 255 - MEAN[2]) / STD[2];
  }
  const out = await model({ pixel_values: new Tensor('float32', input, [1, 3, height, width]) });
  const depth = out.predicted_depth as Tensor;
  const data = new Float32Array(depth.data as Float32Array);
  post({ type: 'depth', data, width: depth.dims[2], height: depth.dims[1], ms: performance.now() - t0 }, [data.buffer]);
}

self.onmessage = async (e: MessageEvent<WorkerIn>) => {
  try {
    if (e.data.type === 'init') await init(e.data.base, e.data.width, e.data.height);
    else await infer(e.data.bitmap);
  } catch (err) {
    post({ type: 'error', message: err instanceof Error ? err.message : String(err) });
  }
};
