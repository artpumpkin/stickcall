// Scored prompt rounds. Each browser scores only its own player (0-100) and sends it; the server
// pairs the two scores and sends both back. Poses are body-relative: origin mid-shoulder, unit
// shoulder width, y down, subject's left is +x.
import type { Pose } from './pose';

export const ROUND_FREEZE_MS = 11_000; // after the prompt appears: play, then 3-2-1, then freeze
export const COUNTDOWN_MS = 3000;

const c01 = (v: number) => Math.max(0, Math.min(1, v));
const d = (p: Pose, i: number, x: number, y: number) => Math.hypot(p.x[i] - x, p.y[i] - y);

/** Both wrists up by the face, close together, elbows out. */
function heart(p: Pose) {
  if (!p.v[15] || !p.v[16]) return 0;
  const noseY = p.v[0] ? p.y[0] : -1;
  const up = c01((noseY + 0.25 - Math.max(p.y[15], p.y[16])) / 0.6);
  const close = c01(1 - (d(p, 15, p.x[16], p.y[16]) - 0.35) / 0.9);
  const elbows = p.v[13] && p.v[14] ? c01((Math.abs(p.x[13] - p.x[14]) - 1.0) / 0.8) : 0.5;
  return up * (0.6 * close + 0.4 * elbows);
}
/** Hands on hips with elbows out, or one fist high and the other hand low. */
function hero(p: Pose) {
  let hips = 0;
  if (p.v[15] && p.v[16]) {
    const hy = p.v[23] && p.v[24] ? (p.y[23] + p.y[24]) / 2 : 1.55;
    const lx = p.v[23] ? p.x[23] : 0.32, rx = p.v[24] ? p.x[24] : -0.32;
    const near = c01(1 - (Math.max(d(p, 15, lx, hy), d(p, 16, rx, hy)) - 0.3) / 0.6);
    const out = p.v[13] && p.v[14] ? c01(((p.x[13] - p.x[11]) + (p.x[12] - p.x[14])) / 0.8) : 0.5;
    hips = near * (0.6 + 0.4 * out);
  }
  let fist = 0;
  if (p.v[15] || p.v[16]) {
    const hi = Math.min(p.v[15] ? p.y[15] : 9, p.v[16] ? p.y[16] : 9);
    const lo = Math.max(p.v[15] ? p.y[15] : 9, p.v[16] ? p.y[16] : 9);
    fist = c01((-1.2 - hi) / 0.5) * (lo === 9 ? 0.7 : c01((lo - 0.2) / 0.5));
  }
  return Math.max(hips, 0.9 * fist);
}
/** Both arms straight up. */
function sky(p: Pose) {
  if (!p.v[15] || !p.v[16]) return 0;
  const h = c01((-1.2 - Math.max(p.y[15], p.y[16])) / 0.6);
  const e = p.v[13] && p.v[14] ? c01((-0.3 - Math.max(p.y[13], p.y[14])) / 0.5) : h;
  return 0.7 * h + 0.3 * e;
}

const MOVERS = [13, 14, 15, 16, 25, 26, 27, 28];

/** Per-round accumulator for one player. */
export class RoundScorer {
  i = -1;
  private wave = 0; private dance = 0; private mirSum = 0; private mirN = 0; private shape = 0; private hf = false;
  private prev: Pose | null = null;
  start(i: number) { this.i = i; this.wave = this.dance = this.mirSum = this.mirN = this.shape = 0; this.hf = false; this.prev = null; }
  highFive() { this.hf = true; }
  /** Each frame while the round runs. `inCountdown`: the shape rounds take the best pose of the last 3 s. */
  frame(p: Pose | null, mirror: number | null, inCountdown: boolean, prevCopy: Pose) {
    if (mirror !== null) { this.mirSum += mirror; this.mirN++; }
    if (!p) { this.prev = null; return; }
    if (this.prev) {
      for (const j of [15, 16]) if (p.v[j] && this.prev.v[j] && p.y[j] < 0.1) this.wave += Math.min(0.5, Math.abs(p.x[j] - this.prev.x[j]));
      for (const j of MOVERS) if (p.v[j] && this.prev.v[j]) this.dance += Math.min(0.5, Math.hypot(p.x[j] - this.prev.x[j], p.y[j] - this.prev.y[j]));
    }
    if (inCountdown) {
      const s = this.i === 4 ? heart(p) : this.i === 5 ? hero(p) : this.i === 7 ? sky(p) : 0;
      this.shape = Math.max(this.shape, s);
    }
    prevCopy.x.set(p.x); prevCopy.y.set(p.y); prevCopy.v.set(p.v);
    this.prev = prevCopy;
  }
  /** Final 0-100 score; `mirrorNow` is the live mirror value for "Copy my pose". */
  score(mirrorNow: number) {
    const v = [
      c01(this.wave / 8),                       // wave hello: side-to-side hand travel with the hand up
      this.hf ? 1 : 0,                          // high-five during the round
      mirrorNow,                                // copy my pose: mirror match at the freeze
      c01(this.dance / 40),                     // dance-off: how much arms and legs moved
      this.shape, this.shape,                   // heart, superhero
      this.mirN ? this.mirSum / this.mirN : 0,  // be each other's mirror: average over the round
      this.shape,                               // reach for the sky
    ][this.i] ?? 0;
    return Math.round(c01(v) * 100);
  }
}
