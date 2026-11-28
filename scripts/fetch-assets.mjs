// Copies the ONNX Runtime and MediaPipe wasm files out of node_modules and
// downloads the Depth Anything V2 (small) and BlazeFace models into public/,
// so the booth runs with no network at all. Run once: `npm run assets`.
import { copyFile, mkdir, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const pub = join(root, 'public');

const MODEL_ID = 'onnx-community/depth-anything-v2-small';
const MODEL_FILES = ['config.json', 'preprocessor_config.json', 'onnx/model_fp16.onnx'];
const ORT_FILES = ['ort-wasm-simd-threaded.asyncify.mjs', 'ort-wasm-simd-threaded.asyncify.wasm'];
const MEDIAPIPE_FILES = ['vision_wasm_internal.js', 'vision_wasm_internal.wasm'];
const FACE_MODEL = {
  url: 'https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite',
  dest: 'models/blaze_face_short_range.tflite',
};

async function exists(path) {
  try {
    return (await stat(path)).size > 0;
  } catch {
    return false;
  }
}

await mkdir(join(pub, 'ort'), { recursive: true });
for (const file of ORT_FILES) {
  await copyFile(join(root, 'node_modules/onnxruntime-web/dist', file), join(pub, 'ort', file));
  console.log(`ort/${file}`);
}

await mkdir(join(pub, 'mediapipe'), { recursive: true });
for (const file of MEDIAPIPE_FILES) {
  await copyFile(join(root, 'node_modules/@mediapipe/tasks-vision/wasm', file), join(pub, 'mediapipe', file));
  console.log(`mediapipe/${file}`);
}

async function download(url, rel) {
  const dest = join(pub, rel);
  if (await exists(dest)) {
    console.log(`${rel} (already present)`);
    return;
  }
  await mkdir(dirname(dest), { recursive: true });
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`);
  await writeFile(dest, Buffer.from(await res.arrayBuffer()));
  console.log(`${rel} (${((await stat(dest)).size / 1e6).toFixed(1)} MB)`);
}

for (const file of MODEL_FILES) {
  await download(`https://huggingface.co/${MODEL_ID}/resolve/main/${file}`, `models/${MODEL_ID}/${file}`);
}
await download(FACE_MODEL.url, FACE_MODEL.dest);
