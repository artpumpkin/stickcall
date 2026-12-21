import { FilesetResolver, PoseLandmarker, type NormalizedLandmark } from '@mediapipe/tasks-vision';

export const N = 33;
export const FRAME_BYTES = 140;
const RANGE = 8;

/** Body-relative pose: origin mid-shoulder, unit = shoulder width, subject's left is +x. */
export type Pose = { x: Float32Array; y: Float32Array; v: Uint8Array };
export const newPose = (): Pose => ({ x: new Float32Array(N), y: new Float32Array(N), v: new Uint8Array(N) });
export function copyPose(src: Pose, dst: Pose = newPose()): Pose {
  dst.x.set(src.x); dst.y.set(src.y); dst.v.set(src.v); return dst;
}
export function fromPoints(points: number[][], dst: Pose = newPose()): Pose {
  for (let i = 0; i < N; i++) { dst.x[i] = points[i][0]; dst.y[i] = points[i][1]; dst.v[i] = 1; }
  return dst;
}

// ---------- wire format ----------
const q = (v: number) => Math.max(0, Math.min(65535, Math.round(((v + RANGE) / (2 * RANGE)) * 65535)));
const dq = (u: number) => (u / 65535) * 2 * RANGE - RANGE;

export function encode(p: Pose, seq: number): ArrayBuffer {
  const buf = new ArrayBuffer(FRAME_BYTES);
  const dv = new DataView(buf);
  dv.setUint8(0, 1);
  dv.setUint16(1, seq & 0xffff, true);
  for (let i = 0; i < N; i++) {
    dv.setUint16(3 + i * 4, q(p.x[i]), true);
    dv.setUint16(5 + i * 4, q(p.y[i]), true);
    if (p.v[i]) dv.setUint8(135 + (i >> 3), dv.getUint8(135 + (i >> 3)) | (1 << (i & 7)));
  }
  return buf;
}
export function decode(buf: ArrayBuffer, dst: Pose = newPose()): { seq: number; pose: Pose } | null {
  if (buf.byteLength !== FRAME_BYTES) return null;
  const dv = new DataView(buf);
  if (dv.getUint8(0) !== 1) return null;
  for (let i = 0; i < N; i++) {
    dst.x[i] = dq(dv.getUint16(3 + i * 4, true));
    dst.y[i] = dq(dv.getUint16(5 + i * 4, true));
    dst.v[i] = (dv.getUint8(135 + (i >> 3)) >> (i & 7)) & 1;
  }
  return { seq: dv.getUint16(1, true), pose: dst };
}

// ---------- One Euro filter (Casiez et al.) ----------
class OneEuro {
  private xPrev = 0; private dxPrev = 0; private tPrev = -1;
  constructor(private minCutoff = 1.2, private beta = 0.04, private dCutoff = 1) {}
  private static alpha(cutoff: number, dt: number) { const tau = 1 / (2 * Math.PI * cutoff); return 1 / (1 + tau / dt); }
  reset() { this.tPrev = -1; }
  filter(x: number, t: number) {
    if (this.tPrev < 0) { this.tPrev = t; this.xPrev = x; this.dxPrev = 0; return x; }
    const dt = Math.max(1e-3, t - this.tPrev);
    const dx = (x - this.xPrev) / dt;
    const ad = OneEuro.alpha(this.dCutoff, dt);
    const dxHat = ad * dx + (1 - ad) * this.dxPrev;
    const a = OneEuro.alpha(this.minCutoff + this.beta * Math.abs(dxHat), dt);
    const xHat = a * x + (1 - a) * this.xPrev;
    this.xPrev = xHat; this.dxPrev = dxHat; this.tPrev = t;
    return xHat;
  }
}

// ---------- camera + pose model ----------
const WASM_BYTES = 14_754_812, MODEL_BYTES = 5_777_746; // fallbacks when Content-Length is missing
const MODEL_URL = '/models/pose_landmarker_lite.task';

/** GET with byte progress; resolves to the whole body. */
async function fetchBytes(url: string, fallbackTotal: number, onBytes: (got: number, total: number) => void): Promise<Uint8Array> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  const total = Number(res.headers.get('content-length')) || fallbackTotal;
  if (!res.body) { const b = new Uint8Array(await res.arrayBuffer()); onBytes(b.length, b.length); return b; }
  const reader = res.body.getReader(), chunks: Uint8Array[] = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value); got += value.length; onBytes(got, Math.max(total, got));
  }
  const out = new Uint8Array(got);
  let o = 0; for (const c of chunks) { out.set(c, o); o += c.length; }
  return out;
}

export type LoadProgress = { got: number; total: number };

export class Tracker {
  readonly pose = newPose();
  has = false;
  /** Called when the camera stops on its own (unplugged, permission revoked, OS took it). */
  onLost: (() => void) | null = null;
  private lm?: PoseLandmarker;
  private loading?: Promise<void>;
  private fileset?: Awaited<ReturnType<typeof FilesetResolver.forVisionTasks>>;
  private modelBuf?: Uint8Array;
  private delegate: 'GPU' | 'CPU' = 'GPU';
  private failures = 0;
  private stream?: MediaStream;
  private lastVideoTime = -1;
  private lastFrameAt = 0;
  private lastSeen = 0;
  private scale = 0;
  /** Where the body sits in the camera image, for the framing guide: mid-shoulder (0..1 of width and height),
   *  the figure's unit and the raw shoulder width (both as a share of image height), and whether a shoulder is cut off. */
  readonly frame = { cx: 0.5, cy: 0.5, unit: 0, sw: 0, cut: false };
  /** Last time a face was seen without both shoulders (someone sitting too close). */
  faceOnlyAt = -1e9;
  private fx = Array.from({ length: N }, () => new OneEuro());
  private fy = Array.from({ length: N }, () => new OneEuro());

  constructor(private video: HTMLVideoElement) {}

  /** Camera image width / height, or 0 before the first frame. */
  get aspect() { const v = this.video; return v.videoWidth && v.videoHeight ? v.videoWidth / v.videoHeight : 0; }
  get cameraLive() { return !!this.stream?.getVideoTracks().some((t) => t.readyState === 'live'); }

  async startCamera() {
    if (this.cameraLive) { if (this.video.paused) await this.video.play().catch(() => {}); return; }
    this.stop();
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 30 } },
      audio: false,
    });
    this.stream = stream;
    for (const t of stream.getVideoTracks()) t.addEventListener('ended', () => { if (this.stream === stream) { this.stop(); this.onLost?.(); } });
    this.video.srcObject = stream;
    await this.video.play();
    this.lastFrameAt = performance.now();
  }

  /** Downloads wasm + model with progress (once), then builds the landmarker. */
  loadModel(onProgress?: (p: LoadProgress) => void): Promise<void> {
    if (this.lm) return Promise.resolve();
    this.loading ??= (async () => {
      this.fileset ??= await FilesetResolver.forVisionTasks(`/mpwasm/${__MP_VERSION__}`);
      const got = [0, this.modelBuf ? MODEL_BYTES : 0], total = [WASM_BYTES, MODEL_BYTES];
      const report = () => onProgress?.({ got: got[0] + got[1], total: total[0] + total[1] });
      // Warm the HTTP / service worker cache for the wasm while we fetch the model into memory.
      const wasm = fetchBytes(this.fileset.wasmBinaryPath, WASM_BYTES, (g, t) => { got[0] = g; total[0] = t; report(); }).then(() => undefined);
      const model = this.modelBuf ? Promise.resolve(this.modelBuf) : fetchBytes(MODEL_URL, MODEL_BYTES, (g, t) => { got[1] = g; total[1] = t; report(); });
      const [, buf] = await Promise.all([wasm, model]);
      this.modelBuf = buf;
      await this.build();
    })().catch((e) => { this.loading = undefined; throw e; });
    return this.loading;
  }

  private async build() {
    const make = (delegate: 'GPU' | 'CPU') => PoseLandmarker.createFromOptions(this.fileset!, {
      baseOptions: { modelAssetBuffer: this.modelBuf!, delegate },
      runningMode: 'VIDEO',
      numPoses: 1,
    });
    try { this.lm = await make(this.delegate); }
    catch { this.delegate = 'CPU'; this.lm = await make('CPU'); }
  }

  /** Test mode: a scripted skeleton stands in for the camera (?selftest). */
  fake = false;
  /** ?selftest=upper: the scripted skeleton has no legs, like a player sitting at a desk. */
  fakeUpper = false;
  get ready() { return this.fake || !!this.lm; }
  setFake(points: number[][]) {
    for (let i = 0; i < N; i++) { this.pose.x[i] = points[i][0]; this.pose.y[i] = points[i][1]; this.pose.v[i] = this.fakeUpper && i >= 23 ? 0 : 1; }
    this.has = true;
  }

  /** Run the model on the newest camera frame, if there is one. */
  tick(nowMs: number) {
    if (this.fake) return;
    const v = this.video;
    if (!this.lm || v.readyState < 2 || v.currentTime === this.lastVideoTime) {
      if (this.has && nowMs - this.lastSeen > 400) this.has = false;
      // iOS pauses the video when the page is backgrounded; resume it.
      if (this.cameraLive && v.paused && nowMs - this.lastFrameAt > 1000 && !document.hidden) { this.lastFrameAt = nowMs; v.play().catch(() => {}); }
      return;
    }
    this.lastVideoTime = v.currentTime;
    this.lastFrameAt = nowMs;
    let res;
    try { res = this.lm.detectForVideo(v, nowMs); this.failures = 0; }
    catch (e) {
      // A lost GPU context makes every call throw: rebuild on the CPU after a few failures.
      if (++this.failures === 5 && this.delegate === 'GPU') {
        console.warn('pose model failing on GPU, switching to CPU', e);
        try { this.lm.close(); } catch { /* ignore */ }
        this.lm = undefined; this.delegate = 'CPU';
        this.build().catch(() => {}).finally(() => { this.failures = 0; });
      }
      this.has = false;
      return;
    }
    const lms = res.landmarks?.[0];
    if (lms && this.process(lms, v.videoWidth / Math.max(1, v.videoHeight), nowMs / 1000)) this.lastSeen = nowMs;
    else if (nowMs - this.lastSeen > 400) { this.has = false; this.fx.forEach((f) => f.reset()); this.fy.forEach((f) => f.reset()); }
  }

  private process(lm: NormalizedLandmark[], aspect: number, t: number): boolean {
    const vis = (i: number) => (lm[i].visibility ?? 0) > 0.5;
    if (!vis(11) || !vis(12)) { if (vis(0)) this.faceOnlyAt = t * 1000; return false; }
    const X = (i: number) => lm[i].x * aspect, Y = (i: number) => lm[i].y;
    const cx = (X(11) + X(12)) / 2, cy = (Y(11) + Y(12)) / 2;
    const sw = Math.hypot(X(11) - X(12), Y(11) - Y(12));
    let cand = sw;
    if (vis(23) && vis(24)) cand = Math.max(sw, Math.hypot((X(23) + X(24)) / 2 - cx, (Y(23) + Y(24)) / 2 - cy) / 1.6);
    if (this.scale > 0) cand = Math.max(cand, this.scale * 0.75);
    this.scale = this.scale > 0 ? this.scale * 0.9 + cand * 0.1 : cand;
    const s = this.scale;
    const f = this.frame, edge = (i: number) => lm[i].x < 0.02 || lm[i].x > 0.98 || lm[i].y > 0.98;
    f.cx = cx / aspect; f.cy = cy; f.unit = s; f.sw = sw; f.cut = edge(11) || edge(12);
    for (let i = 0; i < N; i++) {
      this.pose.x[i] = this.fx[i].filter((X(i) - cx) / s, t);
      this.pose.y[i] = this.fy[i].filter((Y(i) - cy) / s, t);
      this.pose.v[i] = vis(i) ? 1 : 0;
    }
    this.has = true;
    return true;
  }

  /** Shoulders and at least one wrist in frame. */
  get inFrame() {
    const v = this.pose.v;
    return this.has && !!v[11] && !!v[12] && (!!v[15] || !!v[16]);
  }

  /** Releases the camera (the browser's recording light goes off). The model stays loaded. */
  stop() {
    const s = this.stream;
    this.stream = undefined;
    s?.getTracks().forEach((t) => t.stop());
    this.video.srcObject = null;
    this.has = false;
    this.lastVideoTime = -1;
    this.scale = 0;
  }
}

// ---------- partner stream: rebuild the sender's clock from seq, render slightly behind ----------
const FRAME_MS = 1000 / 15;
export class PartnerStream {
  private frames: { t: number; p: Pose }[] = [];
  private lastSeq = -1;
  private wraps = 0;
  private offset = Infinity;
  private offsetAt = 0;
  lastAt = 0;
  push(p: Pose, arrival: number, seq: number) {
    // unwrap the u16 counter; drop late or duplicate frames
    if (this.lastSeq >= 0) {
      if (seq < this.lastSeq && this.lastSeq - seq > 32768) this.wraps++;
      else if (seq <= this.lastSeq && this.lastSeq - seq < 32768) return;
    }
    this.lastSeq = seq;
    const senderT = (seq + this.wraps * 65536) * FRAME_MS;
    // smallest one-way delay seen recently = clock offset; let it relax slowly so drift is tracked
    const off = arrival - senderT;
    if (this.lastAt && arrival - this.lastAt > 500) this.offset = off; // sender paused or throttled: start over
    if (off < this.offset || arrival - this.offsetAt > 2000) { this.offset = Math.min(off, this.offset === Infinity ? off : this.offset + 20); this.offsetAt = arrival; }
    const t = Math.min(arrival, senderT + this.offset);
    this.frames.push({ t, p: copyPose(p) });
    if (this.frames.length > 30) this.frames.shift();
    this.lastAt = arrival;
  }
  clear() { this.frames = []; this.lastAt = 0; this.lastSeq = -1; this.wraps = 0; this.offset = Infinity; }
  sample(t: number, out: Pose): boolean {
    const f = this.frames;
    if (!f.length || t - this.lastAt > 1500) return false;
    const rt = t - 140;
    if (rt <= f[0].t) { copyPose(f[0].p, out); return true; }
    for (let i = f.length - 1; i > 0; i--) {
      const a = f[i - 1], b = f[i];
      if (rt >= a.t) {
        const k = rt >= b.t ? 1 : (rt - a.t) / Math.max(1, b.t - a.t);
        for (let j = 0; j < N; j++) {
          out.x[j] = a.p.x[j] + (b.p.x[j] - a.p.x[j]) * k;
          out.y[j] = a.p.y[j] + (b.p.y[j] - a.p.y[j]) * k;
          out.v[j] = b.p.v[j] & (a.p.v[j] | (k > 0.5 ? 1 : 0));
        }
        return true;
      }
    }
    copyPose(f[f.length - 1].p, out);
    return true;
  }
}

// ---------- mirror score: same limb directions = mirror images across the centre ----------
const SEGMENTS: [number, number][] = [[11, 13], [13, 15], [12, 14], [14, 16], [23, 25], [25, 27], [24, 26], [26, 28]];
export function mirrorScore(a: Pose, b: Pose): number | null {
  let sum = 0, n = 0, arms = 0;
  SEGMENTS.forEach(([i, j], k) => {
    if (!(a.v[i] && a.v[j] && b.v[i] && b.v[j])) return;
    const ax = a.x[j] - a.x[i], ay = a.y[j] - a.y[i], bx = b.x[j] - b.x[i], by = b.y[j] - b.y[i];
    const la = Math.hypot(ax, ay), lb = Math.hypot(bx, by);
    if (la < 1e-3 || lb < 1e-3) return;
    sum += (ax * bx + ay * by) / (la * lb); n++;
    if (k < 4) arms++;
  });
  if (arms < 3) return null;
  const c = sum / n;
  return Math.max(0, Math.min(1, (c - 0.3) / 0.7));
}
