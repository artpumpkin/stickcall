import { defineConfig } from 'vite';
import { resolve } from 'node:path';
import { readFileSync } from 'node:fs';

const MP_VERSION = JSON.parse(readFileSync(resolve(__dirname, 'node_modules/@mediapipe/tasks-vision/package.json'), 'utf8')).version;

export default defineConfig({
  define: { __MP_VERSION__: JSON.stringify(MP_VERSION) },
  build: {
    target: 'es2022',
    rollupOptions: {
      input: {
        main: resolve(__dirname, 'index.html'),
        terms: resolve(__dirname, 'terms.html'),
        privacy: resolve(__dirname, 'privacy.html'),
        notFound: resolve(__dirname, '404.html'),
      },
    },
  },
  server: {
    proxy: { '/ws': { target: 'ws://localhost:8787', ws: true }, '/api': 'http://localhost:8787' },
  },
});
