/// <reference types="vitest/config" />
import { defineConfig } from 'vite';

// Cross-origin isolation enables SharedArrayBuffer (used for lock-free
// audio-thread <-> UI ring buffers) and high-resolution timers.
const isolation = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
};

export default defineConfig({
  server: { headers: isolation, port: 5173 },
  preview: { headers: isolation, port: 4173 },
  build: { target: 'es2022', sourcemap: true },
  worker: { format: 'es' },
  // onnxruntime-web loads its .wasm at runtime; pre-bundling would break that resolution
  optimizeDeps: { exclude: ['onnxruntime-web'] },
  test: {
    environment: 'node',
    include: ['tests/unit/**/*.test.ts', 'src/**/*.test.ts'],
  },
});
