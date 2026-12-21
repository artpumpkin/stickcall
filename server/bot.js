// Demo partner: a procedurally animated stick figure used when nobody else is
// online within a few seconds. It is always labelled "Demo partner" in the UI.
import { encodePose, N } from './pose.js';

const COUNTRIES = ['US', 'GB', 'FR', 'DE', 'BR', 'JP', 'IN', 'MA', 'ES', 'IT', 'CA', 'MX', 'KR', 'NG', 'TR', 'AU'];
const UA = 0.85, FA = 0.8, TH = 0.85, SH = 0.85; // arm/leg segment lengths in shoulder widths

// arm angles: radians from straight down, positive = outward (away from body)
function arm(points, side, a1, a2, bob) {
  const s = side === 'L' ? 1 : -1; // subject's left is +x
  const sh = [0.5 * s, bob];
  const el = [sh[0] + s * Math.sin(a1) * UA, sh[1] + Math.cos(a1) * UA];
  const wr = [el[0] + s * Math.sin(a1 + a2) * FA, el[1] + Math.cos(a1 + a2) * FA];
  const [iS, iE, iW] = side === 'L' ? [11, 13, 15] : [12, 14, 16];
  points[iS] = sh; points[iE] = el; points[iW] = wr;
  const hand = side === 'L' ? [17, 19, 21] : [18, 20, 22];
  const dx = s * Math.sin(a1 + a2) * 0.18, dy = Math.cos(a1 + a2) * 0.18;
  hand.forEach((h, k) => { points[h] = [wr[0] + dx + (k - 1) * 0.05, wr[1] + dy]; });
}

function leg(points, side, hipX, hipY, a1, a2) {
  const s = side === 'L' ? 1 : -1;
  const hip = [hipX + 0.32 * s, hipY];
  const kn = [hip[0] + s * Math.sin(a1) * TH, hip[1] + Math.cos(a1) * TH];
  const an = [kn[0] + s * Math.sin(a1 + a2) * SH, kn[1] + Math.cos(a1 + a2) * SH];
  const [iH, iK, iA, iHe, iF] = side === 'L' ? [23, 25, 27, 29, 31] : [24, 26, 28, 30, 32];
  points[iH] = hip; points[iK] = kn; points[iA] = an;
  points[iHe] = [an[0], an[1] + 0.08]; points[iF] = [an[0] + 0.15 * s, an[1] + 0.12];
}

function head(points, tilt, bob) {
  const c = [tilt, -1.0 + bob];
  points[0] = c;
  const eye = (dx, dy) => [c[0] + dx, c[1] + dy];
  points[1] = eye(0.08, -0.12); points[2] = eye(0.14, -0.13); points[3] = eye(0.2, -0.12);
  points[4] = eye(-0.08, -0.12); points[5] = eye(-0.14, -0.13); points[6] = eye(-0.2, -0.12);
  points[7] = eye(0.32, -0.05); points[8] = eye(-0.32, -0.05);
  points[9] = eye(0.07, 0.12); points[10] = eye(-0.07, 0.12);
}

const CYCLE = 13; // seconds
export const REACH = [7.0, 8.6]; // high-five window inside the cycle

export function botPose(t, phase) {
  const p = Array.from({ length: N }, () => [0, 0]);
  const c = (t + phase) % CYCLE;
  const bob = Math.sin(t * 2.2) * 0.04;
  let L = [0.25, 0.1], R = [0.25, 0.1], sway = 0, tilt = Math.sin(t * 0.9) * 0.05;
  if (c < 3) { // wave with the right arm
    R = [2.3, -0.6 + Math.sin(t * 9) * 0.55];
  } else if (c < 6.5) { // dance: alternating arms, hips sway
    const k = Math.sin(t * 5);
    L = [1.6 + k * 1.1, -0.9]; R = [1.6 - k * 1.1, -0.9]; sway = k * 0.15; tilt = k * 0.08;
  } else if (c < REACH[1]) { // reach toward the centre for a high-five (right hand)
    const ramp = Math.min(1, (c - 6.5) / 0.5);
    R = [0.25 + ramp * 1.55, 0.1 - ramp * 0.45];
  } else if (c < 11) { // Y pose to copy
    L = [2.6, 0.05]; R = [2.6, 0.05];
  } else { // idle
    L = [0.3 + Math.sin(t) * 0.05, 0.15]; R = [0.3 - Math.sin(t) * 0.05, 0.15];
  }
  arm(p, 'L', L[0], L[1], bob);
  arm(p, 'R', R[0], R[1], bob);
  head(p, tilt, bob);
  leg(p, 'L', sway, 1.55 + bob, 0.05 + Math.max(0, sway) * 0.4, 0);
  leg(p, 'R', sway, 1.55 + bob, 0.05 + Math.max(0, -sway) * 0.4, 0);
  return p;
}

export function inReach(t, phase) {
  const c = (t + phase) % CYCLE;
  return c >= REACH[0] && c <= REACH[1] + 0.4;
}

export function makeBot() {
  return {
    isBot: true,
    country: COUNTRIES[Math.floor(Math.random() * COUNTRIES.length)],
    phase: Math.random() * CYCLE,
    style: Math.floor(Math.random() * 3),
    gear: Math.floor(Math.random() * 7) | (Math.floor(Math.random() * 4) << 3),
    seq: 0,
    t0: Date.now(),
  };
}

const VIS = Array.from({ length: N }, () => true);
export function botFrame(bot, now = Date.now()) {
  const t = (now - bot.t0) / 1000;
  bot.seq = Math.floor((now - bot.t0) / (1000 / 15)); // clock-derived, like the browser sender
  return encodePose(botPose(t, bot.phase), VIS, bot.seq);
}
