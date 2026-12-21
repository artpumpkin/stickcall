// Copies the MediaPipe WASM runtime into public/ and downloads the pose model once,
// so both are served from our own domain (and cached by Cloudflare).
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';

const wasmSrc = 'node_modules/@mediapipe/tasks-vision/wasm';
// Versioned folder: the JS glue in the bundle and the wasm must always come from the same release,
// even for returning visitors whose service worker cached an older runtime.
const mpVersion = JSON.parse(readFileSync('node_modules/@mediapipe/tasks-vision/package.json', 'utf8')).version;
const wasmDst = `public/mpwasm/${mpVersion}`;
mkdirSync(wasmDst, { recursive: true });
for (const f of readdirSync(wasmSrc).filter((n) => !n.includes('module'))) {
  const src = `${wasmSrc}/${f}`, dst = `${wasmDst}/${f}`;
  if (existsSync(dst) && statSync(dst).size === statSync(src).size) continue;
  writeFileSync(dst, readFileSync(src));
}

const model = 'public/models/pose_landmarker_lite.task';
if (!existsSync(model)) {
  mkdirSync('public/models', { recursive: true });
  const url = 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task';
  const res = await fetch(url);
  if (!res.ok) throw new Error(`model download failed: ${res.status}`);
  writeFileSync(model, Buffer.from(await res.arrayBuffer()));
  console.log('downloaded', model);
}
console.log('assets ready');
