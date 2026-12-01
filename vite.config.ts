import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';

const ortVersion = JSON.parse(readFileSync(new URL('./node_modules/onnxruntime-web/package.json', import.meta.url), 'utf8')).version;

export default defineConfig({
  base: './',
  define: { __ORT_VERSION__: JSON.stringify(ortVersion) },
  server: { port: 5176, strictPort: true },
  preview: { port: 4176, strictPort: true },
  worker: { format: 'es' },
  optimizeDeps: { exclude: ['@huggingface/transformers'] },
});
