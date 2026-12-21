// Balloon rally physics, shared by the server and the browser so both compute the same flight.
// Court units: 1 = the figure scale `u`; x from the net (each player sees themself on the left, x < 0),
// y from the shoulder line, down is +. Linear drag keeps the flight closed-form, so a state only
// needs sending when it changes (serve, hit).
export const BALL = {
  k: 1.0,        // drag (1/s)
  g: 2.4,        // gravity (u/s²) → terminal fall speed g/k
  wall: 4.2,     // side walls at ±wall
  floor: 3.33,   // centre height at which the balloon touches the floor (floorY 3.75 − radius)
  r: 0.42,       // radius
  apex: -2.4,    // a hit sends it up to about this height
  side: 0.6,     // a player may hit it up to this far past the net
  reach: 0.62,   // hand-to-centre distance that counts as a touch
  home: 1.95,    // where each figure stands
};
const VT = BALL.g / BALL.k;

/** State `t` seconds after `s` ({x, y, vx, vy}). */
export function ballAt(s, t) {
  const e = Math.exp(-BALL.k * t), f = (1 - e) / BALL.k;
  const y = s.y + VT * t + (s.vy - VT) * f, vy = VT + (s.vy - VT) * e;
  let x = s.x + s.vx * f, vx = s.vx * e;
  // fold into [-wall, wall]: elastic bounces off both side walls
  const W = BALL.wall, P = 4 * W;
  const m = (((x + W) % P) + P) % P;
  if (m <= 2 * W) x = m - W; else { x = 3 * W - m; vx = -vx; }
  return { x, y, vx, vy };
}

function apexTime(s) { return s.vy < 0 ? Math.log((VT - s.vy) / VT) / BALL.k : 0; }

/** Seconds until the falling balloon reaches height `y`; null if it never comes down to it. */
export function timeToY(s, y) {
  let lo = apexTime(s);
  if (ballAt(s, lo).y >= y) return lo === 0 && s.y >= y ? 0 : null;
  let hi = lo + 0.5;
  while (ballAt(s, hi).y < y) { hi += 0.5; if (hi > 30) return null; }
  for (let i = 0; i < 30; i++) { const mid = (lo + hi) / 2; if (ballAt(s, mid).y < y) lo = mid; else hi = mid; }
  return hi;
}
export const floorTime = (s) => timeToY(s, BALL.floor) ?? 30;

/** Rise (negative) from launch to apex for an upward speed v0 < 0. */
const riseOf = (v0) => (VT * Math.log((VT - v0) / VT) + v0) / BALL.k;

/** A hit at (x, y), aimed to come down at hand height over `tx`. Same result on server and client. */
export function launch(x, y, tx) {
  const want = Math.min(-0.8, BALL.apex - y);
  let lo = -15, hi = -0.2; // riseOf(lo) < want < riseOf(hi)
  for (let i = 0; i < 40; i++) { const mid = (lo + hi) / 2; if (riseOf(mid) < want) lo = mid; else hi = mid; }
  const vy = (lo + hi) / 2;
  const T = timeToY({ x, y, vx: 0, vy }, Math.max(0.3, y)) ?? 3;
  let vx = ((tx - x) * BALL.k) / (1 - Math.exp(-BALL.k * T));
  vx = Math.max(-9, Math.min(9, vx));
  const r = (n) => Math.round(n * 1000) / 1000;
  return { x: r(x), y: r(y), vx: r(vx), vy: r(vy) };
}

/** Where a serve starts: above the given side's figure (−1 = left/A, +1 = right/B), drifting down. */
export const serveState = (side) => ({ x: side * BALL.home, y: -2.6, vx: 0, vy: 0 });
