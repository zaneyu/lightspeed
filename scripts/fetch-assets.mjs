// Copies the ONNX Runtime wasm files out of node_modules and downloads the
// Depth Anything V2 (small) model into public/, so the booth runs with no
// network at all. Run once: `npm run assets`.
import { copyFile, mkdir, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const pub = join(root, 'public');

const MODEL_ID = 'onnx-community/depth-anything-v2-small';
const MODEL_FILES = ['config.json', 'preprocessor_config.json', 'onnx/model_fp16.onnx'];
const ORT_FILES = ['ort-wasm-simd-threaded.asyncify.mjs', 'ort-wasm-simd-threaded.asyncify.wasm'];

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

for (const file of MODEL_FILES) {
  const dest = join(pub, 'models', MODEL_ID, file);
  if (await exists(dest)) {
    console.log(`models/${MODEL_ID}/${file} (already present)`);
    continue;
  }
  await mkdir(dirname(dest), { recursive: true });
  const url = `https://huggingface.co/${MODEL_ID}/resolve/main/${file}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`);
  await writeFile(dest, Buffer.from(await res.arrayBuffer()));
  console.log(`models/${MODEL_ID}/${file} (${((await stat(dest)).size / 1e6).toFixed(1)} MB)`);
}
