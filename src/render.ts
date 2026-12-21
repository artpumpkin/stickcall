import { copyPose, newPose, type Pose } from './pose';

// Palette (mirrors src/tokens.css for the canvas).
export const ME_COLOR = '#FFB627';
export const THEM_COLOR = '#2EE6FF';
export const NET_COLOR = '#FF3DA5';
const ME_HOT = '#FFF1C9', THEM_HOT = '#DDFBFF';
const ME_HALO = 'rgba(255,182,39,0.24)', THEM_HALO = 'rgba(46,230,255,0.24)';
export const OK_COLOR = '#49F5A0';
export const DISPLAY_FONT = `Bungee, Impact, 'Arial Black', system-ui, sans-serif`;
export const MONO_FONT = `'JetBrains Mono', ui-monospace, Menlo, monospace`;
const EMOJI_FONT = `system-ui, 'Apple Color Emoji', 'Segoe UI Emoji', 'Noto Color Emoji', sans-serif`;

export const EMOJIS = ['😂', '❤️', '👏', '😮', '🔥', '👋'];
export const EMOJI_NAMES = ['laughing', 'heart', 'applause', 'wow', 'fire', 'wave'];

const BONES: [number, number][] = [
  [11, 12], [11, 13], [13, 15], [12, 14], [14, 16],
  [11, 23], [12, 24], [23, 24], [23, 25], [25, 27], [24, 26], [26, 28], [27, 31], [28, 32],
];

// ---------- layout ----------
export type Insets = { top: number; bottom: number; left: number; right: number };
export const NO_INSETS: Insets = { top: 0, bottom: 0, left: 0, right: 0 };
export type Layout = { W: number; H: number; u: number; cx: number; meX: number; themX: number; y: number; floorY: number; plateY: number; ins: Insets };

/**
 * Fits two figures (head top ≈ y-1.5u, name plates ≈ y+4.5u; centres ±1.95u, arm reach ≈ 2.4u)
 * into the area left free by the HUD. The ±1.95u centre offset is what high-five detection uses.
 */
export function layout(W: number, H: number, ins: Insets = NO_INSETS, maxU = 140): Layout {
  const sw = Math.max(1, W - ins.left - ins.right), sh = Math.max(1, H - ins.top - ins.bottom);
  const FIG_H = 6.0, FIG_W = 8.8;
  const u = Math.max(14, Math.min(maxU, sh / FIG_H, sw / FIG_W));
  const cx = ins.left + sw / 2;
  const y = ins.top + (sh - FIG_H * u) / 2 + 1.5 * u;
  return { W, H, u, cx, meX: cx - 1.95 * u, themX: cx + 1.95 * u, y, floorY: y + 3.75 * u, plateY: y + 3.95 * u, ins };
}

/** Screen position of landmark i. `mirror` draws the pose as a selfie (used for "you"). */
export function screenPt(p: Pose, i: number, ax: number, ay: number, u: number, mirror: boolean): [number, number] {
  return [ax + (mirror ? -p.x[i] : p.x[i]) * u, ay + p.y[i] * u];
}

// ---------- figures: three-pass neon tube, no shadowBlur ----------
export type Who = 'me' | 'them';
function figurePath(p: Pose, ax: number, ay: number, u: number, mirror: boolean): Path2D {
  const path = new Path2D();
  const X = (i: number) => ax + (mirror ? -p.x[i] : p.x[i]) * u, Y = (i: number) => ay + p.y[i] * u;
  for (const [a, b] of BONES) {
    if (!p.v[a] || !p.v[b]) continue;
    path.moveTo(X(a), Y(a)); path.lineTo(X(b), Y(b));
  }
  let hx: number | null = null, hy = 0;
  if (p.v[7] && p.v[8]) { hx = (X(7) + X(8)) / 2; hy = (Y(7) + Y(8)) / 2; }
  else if (p.v[0]) { hx = X(0); hy = Y(0) - u * 0.05; }
  const r = u * 0.38;
  if (hx !== null && p.v[11] && p.v[12]) {
    const nx = (X(11) + X(12)) / 2, ny = (Y(11) + Y(12)) / 2;
    const dx = hx - nx, dy = hy - ny, d = Math.hypot(dx, dy) || 1;
    path.moveTo(nx, ny); path.lineTo(hx - (dx / d) * r, hy - (dy / d) * r);
  }
  if (hx !== null) { path.moveTo(hx + r, hy); path.arc(hx, hy, r, 0, Math.PI * 2); }
  return path;
}

/** Figure styles a player can pick. The index is what travels over the wire. */
export const FIG_STYLES = ['Neon', 'Sticker', 'Pixel'] as const;
export const FIG_STYLE_COUNT = FIG_STYLES.length;
export const clampStyle = (s: unknown) => { const n = Number(s) | 0; return n >= 0 && n < FIG_STYLE_COUNT ? n : 0; };

function headOf(p: Pose, ax: number, ay: number, u: number, mirror: boolean): [number, number] | null {
  const X = (i: number) => ax + (mirror ? -p.x[i] : p.x[i]) * u, Y = (i: number) => ay + p.y[i] * u;
  if (p.v[7] && p.v[8]) return [(X(7) + X(8)) / 2, (Y(7) + Y(8)) / 2];
  if (p.v[0]) return [X(0), Y(0) - u * 0.05];
  return null;
}

/** Sticker: chunky rounded limbs, white die-cut outline, drop shadow, dot eyes. */
function drawSticker(ctx: CanvasRenderingContext2D, p: Pose, ax: number, ay: number, u: number, mirror: boolean, who: Who, tier: number) {
  const color = who === 'me' ? ME_COLOR : THEM_COLOR;
  const path = figurePath(p, ax, ay, u, mirror);
  const head = headOf(p, ax, ay, u, mirror);
  const w = Math.max(5, u * 0.3), edge = Math.max(3, u * 0.12), hr = u * 0.38 + w * 0.3, r = u * 0.2;
  const hands: [number, number][] = [];
  for (const i of [15, 16]) if (p.v[i]) hands.push(screenPt(p, i, ax, ay, u, mirror));
  const pass = (style: string, extra: number, dx: number, dy: number) => {
    ctx.strokeStyle = ctx.fillStyle = style; ctx.lineWidth = w + extra;
    if (dx || dy) { ctx.save(); ctx.translate(dx, dy); }
    ctx.stroke(path);
    if (head) { ctx.beginPath(); ctx.arc(head[0], head[1], hr + extra / 2, 0, Math.PI * 2); ctx.fill(); }
    for (const [x, y] of hands) { ctx.beginPath(); ctx.arc(x, y, r + extra / 2, 0, Math.PI * 2); ctx.fill(); }
    if (dx || dy) ctx.restore();
  };
  if (tier < 2) pass('rgba(0,0,0,0.45)', edge * 2, u * 0.07, u * 0.09);
  pass('#ffffff', edge * 2, 0, 0);
  pass(color, 0, 0, 0);
  // the stranger's hands are white with a coloured ring (a second cue besides colour)
  if (who === 'them') { ctx.fillStyle = '#ffffff'; for (const [x, y] of hands) { ctx.beginPath(); ctx.arc(x, y, r * 0.55, 0, Math.PI * 2); ctx.fill(); } }
  if (head) {
    ctx.fillStyle = '#15102a';
    for (const s of [-1, 1]) { ctx.beginPath(); ctx.arc(head[0] + s * u * 0.14, head[1] - u * 0.03, Math.max(1.5, u * 0.055), 0, Math.PI * 2); ctx.fill(); }
  }
}

/** Pixel: 8-bit blocks snapped to a screen grid. */
function drawPixel(ctx: CanvasRenderingContext2D, p: Pose, ax: number, ay: number, u: number, mirror: boolean, who: Who, tier: number) {
  const color = who === 'me' ? ME_COLOR : THEM_COLOR, hot = who === 'me' ? ME_HOT : THEM_HOT, halo = who === 'me' ? ME_HALO : THEM_HALO;
  const px = Math.max(3, Math.round(u * 0.17));
  const X = (i: number) => ax + (mirror ? -p.x[i] : p.x[i]) * u, Y = (i: number) => ay + p.y[i] * u;
  if (tier === 0) { ctx.strokeStyle = halo; ctx.lineWidth = px * 3.2; ctx.stroke(figurePath(p, ax, ay, u, mirror)); }
  const cell = (x: number, y: number, n = 1) => ctx.fillRect(Math.round(x / px - n / 2) * px, Math.round(y / px - n / 2) * px, px * n, px * n);
  const line = (x0: number, y0: number, x1: number, y1: number) => {
    const n = Math.max(1, Math.ceil(Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0)) / px));
    for (let i = 0; i <= n; i++) cell(x0 + ((x1 - x0) * i) / n, y0 + ((y1 - y0) * i) / n);
  };
  ctx.fillStyle = color;
  for (const [a, b] of BONES) if (p.v[a] && p.v[b]) line(X(a), Y(a), X(b), Y(b));
  const head = headOf(p, ax, ay, u, mirror);
  if (head) {
    const hr = u * 0.4, steps = Math.max(12, Math.ceil((hr * 2 * Math.PI) / px) * 2);
    if (p.v[11] && p.v[12]) line((X(11) + X(12)) / 2, (Y(11) + Y(12)) / 2, head[0], head[1] + hr);
    for (let i = 0; i < steps; i++) { const a = (i / steps) * Math.PI * 2; cell(head[0] + Math.cos(a) * hr, head[1] + Math.sin(a) * hr); }
    ctx.fillStyle = hot; cell(head[0] - u * 0.14, head[1] - u * 0.04); cell(head[0] + u * 0.14, head[1] - u * 0.04);
  }
  // hands: solid block for you, hollow block for the stranger
  for (const i of [15, 16]) {
    if (!p.v[i]) continue;
    const x = X(i), y = Y(i);
    ctx.fillStyle = color; cell(x, y, 3);
    ctx.fillStyle = who === 'me' ? hot : '#07060f'; cell(x, y, 1);
  }
}

/**
 * Stand-in legs: a player whose camera only sees the upper body (sitting at a desk, phone at arm's length)
 * still gets a complete figure standing on the floor line. Real leg joints are used wherever they are visible.
 * Draw-time only: the tracked pose, the frames on the wire and high-five detection are untouched.
 */
const legScratch = newPose();
const HIP_Y = 1.5, KNEE_DY = 1.1, ANKLE_Y = 3.7, HIP_HALF = 0.3;
export function withLegs(p: Pose): Pose {
  if (!p.v[11] || !p.v[12]) return p;
  if (p.v[23] && p.v[24] && p.v[25] && p.v[26] && p.v[27] && p.v[28]) return p;
  const q = copyPose(p, legScratch);
  const mx = (p.x[11] + p.x[12]) / 2, my = (p.y[11] + p.y[12]) / 2;
  const hipsReal = !!(p.v[23] && p.v[24]);
  if (!hipsReal) {
    const side = p.x[11] <= p.x[12] ? -1 : 1; // keep each hip under its own shoulder
    q.x[23] = mx + side * HIP_HALF; q.x[24] = mx - side * HIP_HALF;
    q.y[23] = q.y[24] = my + HIP_Y; q.v[23] = q.v[24] = 1;
  }
  for (const [hip, knee, ankle, foot] of [[23, 25, 27, 31], [24, 26, 28, 32]]) {
    const out = Math.sign(q.x[hip] - (q.x[23] + q.x[24]) / 2) || 1;
    if (!hipsReal || !p.v[knee]) {
      q.x[knee] = q.x[hip] + out * 0.06; q.y[knee] = q.y[hip] + KNEE_DY; q.v[knee] = 1;
      q.x[ankle] = q.x[knee] + out * 0.06; q.y[ankle] = hipsReal ? q.y[knee] + KNEE_DY : my + ANKLE_Y; q.v[ankle] = 1;
      q.v[foot] = 0;
    } else if (!p.v[ankle]) {
      q.x[ankle] = q.x[knee]; q.y[ankle] = q.y[knee] + KNEE_DY; q.v[ankle] = 1; q.v[foot] = 0;
    }
  }
  return q;
}

/** tier 0 = halo pass, 1+ = no halo. `style` is an index into FIG_STYLES. */
export function drawFigure(ctx: CanvasRenderingContext2D, p: Pose, ax: number, ay: number, u: number, mirror: boolean, who: Who, alpha = 1, tier = 0, style = 0) {
  p = withLegs(p);
  if (style === 1 || style === 2) {
    const prev = ctx.globalAlpha;
    ctx.globalAlpha = prev * alpha; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    (style === 1 ? drawSticker : drawPixel)(ctx, p, ax, ay, u, mirror, who, tier);
    ctx.globalAlpha = prev;
    return;
  }
  const color = who === 'me' ? ME_COLOR : THEM_COLOR, hot = who === 'me' ? ME_HOT : THEM_HOT, halo = who === 'me' ? ME_HALO : THEM_HALO;
  const path = figurePath(p, ax, ay, u, mirror);
  const w = Math.max(3, u * 0.16);
  const prevAlpha = ctx.globalAlpha;
  ctx.globalAlpha = prevAlpha * alpha;
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  if (tier === 0) { ctx.strokeStyle = halo; ctx.lineWidth = w * 2.8; ctx.stroke(path); }
  ctx.strokeStyle = color; ctx.lineWidth = w; ctx.stroke(path);
  if (alpha > 0.5) { ctx.strokeStyle = hot; ctx.globalAlpha = prevAlpha * alpha * 0.85; ctx.lineWidth = Math.max(1, w * 0.32); ctx.stroke(path); ctx.globalAlpha = prevAlpha * alpha; }
  // hands: filled for you, rings for the stranger (a second cue besides colour)
  const r = u * 0.14;
  for (const i of [15, 16]) {
    if (!p.v[i]) continue;
    const [x, y] = screenPt(p, i, ax, ay, u, mirror);
    ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2);
    if (who === 'me') {
      if (tier === 0) { ctx.fillStyle = halo; ctx.beginPath(); ctx.arc(x, y, r * 1.9, 0, Math.PI * 2); ctx.fill(); ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); }
      ctx.fillStyle = color; ctx.fill();
      ctx.strokeStyle = hot; ctx.lineWidth = 1; ctx.stroke();
    } else {
      ctx.strokeStyle = color; ctx.lineWidth = Math.max(2, u * 0.06); ctx.stroke();
      ctx.beginPath(); ctx.arc(x, y, Math.max(1, r - u * 0.05), 0, Math.PI * 2);
      ctx.strokeStyle = hot; ctx.lineWidth = 1; ctx.stroke();
    }
  }
  ctx.globalAlpha = prevAlpha;
}

/** Dashed outline of a pose: framing guide and "searching" placeholder. */
export function drawGhost(ctx: CanvasRenderingContext2D, p: Pose, ax: number, ay: number, u: number, mirror: boolean, color: string, alpha: number, dashOffset = 0) {
  const path = figurePath(p, ax, ay, u, mirror);
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.strokeStyle = color; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  ctx.lineWidth = Math.max(1.5, u * 0.06);
  ctx.setLineDash([u * 0.18, u * 0.22]); ctx.lineDashOffset = dashOffset;
  ctx.stroke(path);
  ctx.restore();
}

// ---------- background (pre-rendered once per layout) ----------
export type BgVariant = 'court' | 'plain' | 'clip' | 'landing';
export function buildBackground(W: number, H: number, scale: number, L: Layout, variant: BgVariant): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(W * scale)); c.height = Math.max(1, Math.round(H * scale));
  const g = c.getContext('2d')!;
  g.setTransform(scale, 0, 0, scale, 0, 0);
  const fy = Math.min(H, Math.max(0, L.floorY));
  // sky
  let gr = g.createLinearGradient(0, 0, 0, fy);
  gr.addColorStop(0, '#07060F'); gr.addColorStop(1, '#140B2E');
  g.fillStyle = gr; g.fillRect(0, 0, W, fy);
  // floor
  gr = g.createLinearGradient(0, fy, 0, H);
  gr.addColorStop(0, '#1B0E36'); gr.addColorStop(1, '#07060F');
  g.fillStyle = gr; g.fillRect(0, fy, W, H - fy);
  // faint sky grid
  const step = Math.max(22, L.u * 0.6);
  g.strokeStyle = 'rgba(176,160,255,0.035)'; g.lineWidth = 1;
  g.beginPath();
  for (let x = L.cx % step; x < W; x += step) { g.moveTo(x + 0.5, 0); g.lineTo(x + 0.5, fy); }
  for (let y = fy - step; y > 0; y -= step) { g.moveTo(0, y + 0.5); g.lineTo(W, y + 0.5); }
  g.stroke();
  // horizon glow
  gr = g.createLinearGradient(0, fy - 70, 0, fy);
  gr.addColorStop(0, 'rgba(255,61,165,0)'); gr.addColorStop(1, variant === 'plain' || variant === 'landing' ? 'rgba(255,61,165,0.10)' : 'rgba(255,61,165,0.18)');
  g.fillStyle = gr; g.fillRect(0, fy - 70, W, 70);
  g.strokeStyle = variant === 'plain' || variant === 'landing' ? 'rgba(255,61,165,0.30)' : 'rgba(255,61,165,0.5)'; g.lineWidth = 2;
  g.beginPath(); g.moveTo(0, fy); g.lineTo(W, fy); g.stroke();
  // perspective floor grid, fading toward the horizon
  const depth = H - fy;
  if (depth > 8) {
    g.lineWidth = 1;
    const spread = Math.max(W, depth * 3);
    for (let i = -7; i <= 7; i++) {
      const xb = L.cx + (i / 7) * spread;
      const lg = g.createLinearGradient(0, fy, 0, H);
      lg.addColorStop(0, 'rgba(255,61,165,0)'); lg.addColorStop(1, 'rgba(255,61,165,0.18)');
      g.strokeStyle = lg;
      g.beginPath(); g.moveTo(L.cx, fy); g.lineTo(xb, H); g.stroke();
    }
    for (let i = 1; i <= 8 && variant !== 'landing'; i++) { // the landing page animates these in drawAmbient
      const k = i / 8, yy = fy + depth * k * k;
      g.strokeStyle = `rgba(255,61,165,${(0.04 + 0.14 * k).toFixed(3)})`;
      g.beginPath(); g.moveTo(0, yy); g.lineTo(W, yy); g.stroke();
    }
  }
  // vignette
  gr = g.createRadialGradient(W / 2, H * 0.45, Math.min(W, H) * 0.3, W / 2, H * 0.45, Math.hypot(W, H) * 0.6);
  gr.addColorStop(0, 'rgba(0,0,0,0)'); gr.addColorStop(1, 'rgba(0,0,0,0.55)');
  g.fillStyle = gr; g.fillRect(0, 0, W, H);
  if (variant === 'clip') {
    g.fillStyle = 'rgba(0,0,0,0.16)';
    for (let y = 0; y < H; y += 3) g.fillRect(0, y, W, 1);
    const bar = g.createLinearGradient(0, 0, W, 0);
    bar.addColorStop(0, '#FFB627'); bar.addColorStop(0.5, '#FF3DA5'); bar.addColorStop(1, '#2EE6FF');
    g.fillStyle = bar; g.fillRect(0, 0, W, 4);
  }
  return c;
}

// ---------- landing ambience: rolling floor, aurora, drifting motes, comets ----------
const AMB = ['255,182,39', '255,61,165', '46,230,255'];
let ambGlow: HTMLCanvasElement[] | null = null;
function ambSprites() {
  if (ambGlow) return ambGlow;
  ambGlow = AMB.map((rgb) => {
    const c = document.createElement('canvas'); c.width = c.height = 128;
    const g = c.getContext('2d')!, gr = g.createRadialGradient(64, 64, 0, 64, 64, 64);
    gr.addColorStop(0, `rgba(${rgb},1)`); gr.addColorStop(0.18, `rgba(${rgb},0.45)`); gr.addColorStop(0.5, `rgba(${rgb},0.12)`); gr.addColorStop(1, `rgba(${rgb},0)`);
    g.fillStyle = gr; g.fillRect(0, 0, 128, 128);
    return c;
  });
  return ambGlow;
}
const frac = (n: number) => n - Math.floor(n);
const ambHash = (a: number, b: number) => frac(Math.sin(a * 127.1 + b * 311.7) * 43758.5453);
const MOTES = Array.from({ length: 72 }, (_, i) => ({ x: ambHash(i, 1), y: ambHash(i, 2), z: 0.15 + 0.85 * ambHash(i, 3) ** 2, c: i % 3, ph: ambHash(i, 4) * 6.283 }));
export interface AmbientOpts { scroll: number; vel: number; floorY: number; tier: number; still: boolean }
/** Drawn over the landing background. `scroll` moves the layers at different depths, `vel` (px per frame) stretches the motes. */
export function drawAmbient(ctx: CanvasRenderingContext2D, W: number, H: number, now: number, o: AmbientOpts) {
  const t = o.still ? 0 : now / 1000, shift = Math.min(o.scroll, H), depth = H - o.floorY;
  ctx.save();
  if (depth > 8 && shift < H) {
    ctx.lineWidth = 1;
    const ph = frac(t * 0.22);
    for (let i = 0; i < 8; i++) {
      const k = (i + ph) / 8, yy = o.floorY + depth * k * k - shift;
      ctx.strokeStyle = `rgba(255,61,165,${(0.03 + 0.17 * k).toFixed(3)})`;
      ctx.beginPath(); ctx.moveTo(0, yy); ctx.lineTo(W, yy); ctx.stroke();
    }
  }
  if (o.tier >= 2) { ctx.restore(); return; }
  const sp = ambSprites();
  ctx.globalCompositeOperation = 'lighter';
  // aurora: three wide glows that swing as the page scrolls
  const R = Math.max(W, H) * 0.95;
  for (let i = 0; i < 3; i++) {
    const x = W * (0.5 + 0.42 * Math.sin(t * 0.07 + i * 2.1 + o.scroll / 1400));
    const y = H * (0.5 + 0.4 * Math.sin(o.scroll / 760 + i * 2.4 + t * 0.05));
    ctx.globalAlpha = 0.13;
    ctx.drawImage(sp[(i + 1) % 3], x - R / 2, y - R / 2, R, R);
  }
  // motes
  const n = Math.min(MOTES.length, Math.round((o.tier === 0 ? 72 : 36) * Math.min(1, 0.4 + (W * H) / 1.2e6)));
  const span = H + 60;
  for (let i = 0; i < n; i++) {
    const m = MOTES[i];
    const x = m.x * W + Math.sin(t * 0.25 + m.ph) * 22 * m.z;
    const y = frac((m.y * span - t * (5 + 16 * m.z) - o.scroll * (0.12 + 0.55 * m.z)) / span) * span - 30;
    const s = 5 + 20 * m.z, stretch = Math.min(90, Math.abs(o.vel) * m.z * 2.2);
    ctx.globalAlpha = (0.18 + 0.5 * m.z) * (0.65 + 0.35 * Math.sin(t * 1.4 + m.ph * 5));
    ctx.drawImage(sp[m.c], x - s / 2, y - (s + stretch) / 2, s, s + stretch);
  }
  // comets
  if (o.tier === 0 && !o.still) {
    ctx.lineWidth = 1.5; ctx.lineCap = 'round';
    for (let i = 0; i < 2; i++) {
      const P = 6.5 + i * 4.3, q = t / P + i * 0.37, cyc = Math.floor(q), u = frac(q) / 0.16;
      if (u >= 1) continue;
      const dir = ambHash(cyc, i) > 0.5 ? 1 : -1, y0 = H * (0.06 + 0.5 * ambHash(cyc, i + 9));
      const hx = W * (0.5 + dir * (u * 1.3 - 0.65)), hy = y0 + H * 0.14 * u, len = 150;
      const tx = hx - dir * len, ty = hy - len * 0.16 * (H / W);
      const rgb = AMB[(cyc + i) % 3], lg = ctx.createLinearGradient(tx, ty, hx, hy);
      lg.addColorStop(0, `rgba(${rgb},0)`); lg.addColorStop(1, `rgba(${rgb},0.9)`);
      ctx.globalAlpha = Math.sin(Math.PI * u) * 0.8; ctx.strokeStyle = lg;
      ctx.beginPath(); ctx.moveTo(tx, ty); ctx.lineTo(hx, hy); ctx.stroke();
      ctx.drawImage(sp[(cyc + i) % 3], hx - 9, hy - 9, 18, 18);
    }
  }
  ctx.restore();
}

// ---------- the net ----------
let netHalo: HTMLCanvasElement | null = null;
function haloSprite() {
  if (netHalo) return netHalo;
  netHalo = document.createElement('canvas'); netHalo.width = 48; netHalo.height = 2;
  const g = netHalo.getContext('2d')!, gr = g.createLinearGradient(0, 0, 48, 0);
  gr.addColorStop(0, 'rgba(255,61,165,0)'); gr.addColorStop(0.5, 'rgba(255,61,165,0.5)'); gr.addColorStop(1, 'rgba(255,61,165,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 48, 2);
  return netHalo;
}
/** charge 0..1 grows as the hands approach; `still` disables dash flow (reduced motion / low tier). */
export function drawNet(ctx: CanvasRenderingContext2D, L: Layout, charge: number, now: number, still: boolean, halo: boolean, alphaScale = 1) {
  const top = L.y - 1.9 * L.u, bottom = L.floorY;
  const prev = ctx.globalAlpha;
  if (halo) {
    ctx.globalAlpha = prev * alphaScale * (0.12 + 0.5 * charge);
    const hw = L.u * (0.7 + 0.8 * charge);
    ctx.drawImage(haloSprite(), L.cx - hw, top, hw * 2, bottom - top);
  }
  ctx.globalAlpha = prev * alphaScale * Math.min(1, 0.35 + 0.5 * charge + (still ? 0 : 0.08 * Math.sin(now / 382)));
  ctx.strokeStyle = NET_COLOR; ctx.lineWidth = 2 + 2 * charge; ctx.lineCap = 'round';
  ctx.setLineDash([10, 12]); ctx.lineDashOffset = still ? 0 : -now / 40;
  ctx.beginPath(); ctx.moveTo(L.cx, top); ctx.lineTo(L.cx, bottom); ctx.stroke();
  ctx.setLineDash([]);
  ctx.fillStyle = NET_COLOR;
  ctx.beginPath(); ctx.arc(L.cx, top, 4, 0, Math.PI * 2); ctx.arc(L.cx, bottom, 4, 0, Math.PI * 2); ctx.fill();
  ctx.globalAlpha = prev;
}
export function drawTether(ctx: CanvasRenderingContext2D, a: [number, number], b: [number, number], charge: number) {
  if (charge < 0.05) return;
  const prev = ctx.globalAlpha;
  ctx.globalAlpha = prev * charge * 0.8;
  ctx.strokeStyle = NET_COLOR; ctx.lineWidth = 1.5; ctx.setLineDash([3, 5]);
  ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke();
  ctx.setLineDash([]); ctx.globalAlpha = prev;
}

// ---------- high-five burst (also baked into clips) ----------
const easeOut = (k: number) => 1 - Math.pow(1 - k, 3);
const hash = (i: number) => { const s = Math.sin(i * 127.1 + 311.7) * 43758.5453; return s - Math.floor(s); };
export type BurstOpts = { rm?: boolean; sparks?: boolean; combo?: number; minY?: number; wash?: boolean };
export const BURST_MS = 1000;
/** age in ms since the confirmed high-five. */
export function drawBurst(ctx: CanvasRenderingContext2D, L: Layout, x: number, y: number, age: number, o: BurstOpts = {}) {
  if (age < 0 || age > BURST_MS) return;
  const u = L.u, k = age / BURST_MS;
  ctx.save();
  // brief white wash (≤ .3 alpha, once per burst)
  if (o.wash && !o.rm && age < 120) { ctx.fillStyle = `rgba(255,255,255,${(0.3 * (1 - age / 120)).toFixed(3)})`; ctx.fillRect(0, 0, L.W, L.H); }
  ctx.globalCompositeOperation = 'lighter';
  // shockwave
  if (age < 600) {
    const kk = age / 600;
    const r = o.rm ? 1.2 * u : u * (0.3 + 2.3 * easeOut(kk));
    ctx.globalAlpha = 0.9 * (1 - kk);
    ctx.strokeStyle = '#fff'; ctx.lineWidth = Math.max(1, u * 0.12 * (1 - kk));
    ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.stroke();
  }
  // rays, two batched paths
  const rk = o.rm ? 0.5 : easeOut(Math.min(1, age / 700));
  const r1 = u * (0.4 + 1.6 * rk), len = u * (0.45 - 0.35 * rk);
  ctx.globalAlpha = 1 - k; ctx.lineWidth = Math.max(2, u * 0.08); ctx.lineCap = 'round';
  for (const [col, off] of [[ME_COLOR, 0], [THEM_COLOR, 1]] as const) {
    ctx.strokeStyle = col; ctx.beginPath();
    for (let i = off; i < 16; i += 2) {
      const a = (i / 16) * Math.PI * 2;
      ctx.moveTo(x + Math.cos(a) * r1, y + Math.sin(a) * r1);
      ctx.lineTo(x + Math.cos(a) * (r1 + len), y + Math.sin(a) * (r1 + len));
    }
    ctx.stroke();
  }
  // sparks: stateless (seeded) so live and clip renders match
  if (o.sparks && !o.rm) {
    const t = age;
    for (let i = 0; i < 12; i++) {
      const a = hash(i) * Math.PI * 2, sp = (0.004 + hash(i + 50) * 0.006) * u;
      const sx = x + Math.cos(a) * sp * t, sy = y + Math.sin(a) * sp * t + 0.5 * 0.000004 * u * t * t;
      ctx.fillStyle = i % 2 ? ME_COLOR : THEM_COLOR;
      ctx.globalAlpha = Math.max(0, 1 - k * 1.2);
      ctx.fillRect(sx - 1.5, sy - 1.5, 3, 3);
    }
  }
  // "HIGH FIVE!" with a chromatic split
  const label = o.combo && o.combo > 1 ? `HIGH FIVE! ×${o.combo}` : 'HIGH FIVE!';
  const pop = o.rm ? 1 : age < 140 ? 0.6 + (age / 140) * 0.48 : age < 220 ? 1.08 - ((age - 140) / 80) * 0.08 : 1;
  const size = Math.round(Math.max(20, u * 0.6));
  let ty = y - u * (1.9 + (o.rm ? 0 : 0.5 * easeOut(k)));
  if (o.minY !== undefined) ty = Math.max(o.minY + size, ty);
  ctx.translate(x, ty); ctx.scale(pop, pop);
  ctx.font = `400 ${size}px ${DISPLAY_FONT}`; ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
  const fade = k > 0.7 ? 1 - (k - 0.7) / 0.3 : 1;
  ctx.globalAlpha = fade * 0.9;
  ctx.fillStyle = THEM_COLOR; ctx.fillText(label, -2, 0);
  ctx.fillStyle = ME_COLOR; ctx.fillText(label, 2, 0);
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = fade; ctx.fillStyle = '#fff'; ctx.fillText(label, 0, 0);
  ctx.restore();
}

// ---------- emoji floats (cached sprites) ----------
export type FloatingEmoji = { e: number; mine: boolean; t0: number; dx: number };
const sprites = new Map<string, HTMLCanvasElement>();
function emojiSprite(i: number, px: number) {
  const key = `${i}:${px}`;
  let c = sprites.get(key);
  if (c) return c;
  if (sprites.size > 48) sprites.clear();
  c = document.createElement('canvas'); c.width = c.height = Math.ceil(px * 1.3);
  const g = c.getContext('2d')!;
  g.font = `${px}px ${EMOJI_FONT}`; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(EMOJIS[i], c.width / 2, c.height / 2 + px * 0.06);
  sprites.set(key, c);
  return c;
}
export function drawEmojis(ctx: CanvasRenderingContext2D, L: Layout, list: FloatingEmoji[], now: number, rm = false, dpr = 1) {
  const px = Math.round(L.u * 0.8);
  const prev = ctx.globalAlpha;
  for (const f of list) {
    const age = (now - f.t0) / 1800;
    if (age < 0 || age > 1 || !EMOJIS[f.e]) continue;
    const s = emojiSprite(f.e, Math.round(px * dpr));
    const sc = rm ? 1 : age < 0.11 ? 0.6 + (age / 0.11) * 0.5 : age < 0.2 ? 1.1 - ((age - 0.11) / 0.09) * 0.1 : 1;
    const x = (f.mine ? L.meX : L.themX) + f.dx * L.u + (rm ? 0 : 0.15 * L.u * Math.sin(age * 9));
    const y = L.y - L.u * (1.6 + (rm ? 1 : 2.5) * easeOut(age));
    const w = (s.width / dpr) * sc;
    ctx.globalAlpha = prev * (age > 0.6 ? 1 - (age - 0.6) / 0.4 : 1);
    ctx.drawImage(s, x - w / 2, y - w / 2, w, w);
  }
  ctx.globalAlpha = prev;
}

// ---------- gear: hats and hand trails (src/gear.ts) ----------
const GOLD = '#FFD25A', GOLD_DK = '#B8860B';
/** Hat index from HATS in src/gear.ts, drawn on the head and turned with it. */
export function drawHat(ctx: CanvasRenderingContext2D, p: Pose, ax: number, ay: number, u: number, mirror: boolean, who: Who, hat: number, alpha = 1) {
  if (!hat) return;
  const head = headOf(p, ax, ay, u, mirror); if (!head) return;
  const X = (i: number) => ax + (mirror ? -p.x[i] : p.x[i]) * u, Y = (i: number) => ay + p.y[i] * u;
  let ang = 0;
  if (p.v[11] && p.v[12]) ang = Math.atan2(head[0] - (X(11) + X(12)) / 2, (Y(11) + Y(12)) / 2 - head[1]);
  const r = u * 0.42, color = who === 'me' ? ME_COLOR : THEM_COLOR;
  const prev = ctx.globalAlpha;
  ctx.save();
  ctx.globalAlpha = prev * alpha;
  ctx.translate(head[0], head[1]); ctx.rotate(Math.max(-0.8, Math.min(0.8, ang)));
  ctx.lineJoin = 'round'; ctx.lineCap = 'round'; ctx.lineWidth = Math.max(1.5, u * 0.04);
  const poly = (pts: number[][], fill: string, stroke?: string) => {
    ctx.beginPath(); pts.forEach(([x, y], i) => (i ? ctx.lineTo(x * r, y * r) : ctx.moveTo(x * r, y * r))); ctx.closePath();
    ctx.fillStyle = fill; ctx.fill(); if (stroke) { ctx.strokeStyle = stroke; ctx.stroke(); }
  };
  switch (hat) {
    case 1: { // cap: dome in the player's colour, brim to one side
      ctx.beginPath(); ctx.arc(0, -0.25 * r, 0.98 * r, Math.PI, 0); ctx.closePath();
      ctx.fillStyle = color; ctx.fill(); ctx.strokeStyle = '#07060F'; ctx.stroke();
      poly([[0.2, -0.3], [1.55, -0.18], [1.5, -0.02], [0.2, -0.1]], color, '#07060F');
      ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(0, -1.22 * r, 0.1 * r, 0, Math.PI * 2); ctx.fill();
      break;
    }
    case 2: { // party hat: striped cone with a pom-pom
      poly([[-0.6, -0.75], [0.6, -0.75], [0.05, -2.3]], NET_COLOR, '#FFD1EA');
      ctx.strokeStyle = GOLD; ctx.lineWidth = Math.max(2, u * 0.06);
      for (const k of [0.3, 0.6]) { const y = -0.75 - 1.55 * k, w = 0.6 * (1 - k); ctx.beginPath(); ctx.moveTo(-w * r, y * r); ctx.lineTo(w * r, y * r); ctx.stroke(); }
      ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(0.05 * r, -2.35 * r, 0.18 * r, 0, Math.PI * 2); ctx.fill();
      break;
    }
    case 3: { // top hat
      ctx.fillStyle = '#15102A'; ctx.strokeStyle = '#B9B3D9';
      ctx.beginPath(); ctx.roundRect(-1.0 * r, -0.98 * r, 2.0 * r, 0.2 * r, 0.08 * r); ctx.fill(); ctx.stroke();
      ctx.beginPath(); ctx.roundRect(-0.6 * r, -2.1 * r, 1.2 * r, 1.15 * r, 0.06 * r); ctx.fill(); ctx.stroke();
      ctx.fillStyle = color; ctx.fillRect(-0.6 * r, -1.25 * r, 1.2 * r, 0.2 * r);
      break;
    }
    case 4: { // halo
      ctx.strokeStyle = 'rgba(255,210,90,0.35)'; ctx.lineWidth = Math.max(5, u * 0.16);
      ctx.beginPath(); ctx.ellipse(0, -1.55 * r, 0.75 * r, 0.22 * r, 0, 0, Math.PI * 2); ctx.stroke();
      ctx.strokeStyle = GOLD; ctx.lineWidth = Math.max(2, u * 0.06); ctx.stroke();
      break;
    }
    case 5: { // horns
      for (const sx of [-1, 1]) poly([[0.45 * sx, -0.8], [0.85 * sx, -0.55], [1.05 * sx, -1.55]], '#FF4D6A', '#FFB3C0');
      break;
    }
    case 6: { // crown
      poly([[-0.75, -0.8], [0.75, -0.8], [0.85, -1.75], [0.42, -1.25], [0, -1.9], [-0.42, -1.25], [-0.85, -1.75]], GOLD, GOLD_DK);
      for (const [x, c] of [[-0.42, NET_COLOR], [0, THEM_COLOR], [0.42, NET_COLOR]] as const) { ctx.fillStyle = c; ctx.beginPath(); ctx.arc(x * r, -1.0 * r, 0.1 * r, 0, Math.PI * 2); ctx.fill(); }
      break;
    }
  }
  ctx.restore();
  ctx.globalAlpha = prev;
}
export type TrailPt = { x: number; y: number; t: number };
export const TRAIL_MS = 380;
/** Trail index from TRAILS in src/gear.ts behind one hand's recent screen positions (oldest first). */
export function drawTrail(ctx: CanvasRenderingContext2D, pts: TrailPt[], trail: number, who: Who, now: number, u: number) {
  if (!trail || pts.length < 2) return;
  const color = who === 'me' ? ME_COLOR : THEM_COLOR;
  const prev = ctx.globalAlpha;
  ctx.save(); ctx.lineCap = 'round';
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i], k = 1 - (now - b.t) / TRAIL_MS;
    if (k <= 0) continue;
    if (trail === 1) { // sparks
      ctx.globalAlpha = prev * k; ctx.fillStyle = i % 2 ? '#FFFFFF' : color;
      const j = ((i * 7919) % 13) / 13 - 0.5, sz = Math.max(2, u * 0.07 * k);
      ctx.fillRect(b.x + j * u * 0.3 - sz / 2, b.y - j * u * 0.2 - sz / 2, sz, sz);
    } else if (trail === 2) { // ribbon
      ctx.globalAlpha = prev * k * 0.8; ctx.strokeStyle = color; ctx.lineWidth = Math.max(2, u * 0.22 * k);
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
    } else { // comet
      ctx.globalAlpha = prev * k * 0.9; ctx.fillStyle = i === pts.length - 1 ? '#FFFFFF' : NET_COLOR;
      ctx.beginPath(); ctx.arc(b.x, b.y, Math.max(1.5, u * 0.16 * k), 0, Math.PI * 2); ctx.fill();
    }
  }
  ctx.restore();
  ctx.globalAlpha = prev;
}

// ---------- scored rounds ----------
/** Big 3-2-1 over the court. `msLeft` until the freeze. */
export function drawCountdown(ctx: CanvasRenderingContext2D, L: Layout, msLeft: number, rm = false) {
  if (msLeft <= 0 || msLeft > 3000) return;
  const n = Math.ceil(msLeft / 1000), k = 1 - (msLeft - (n - 1) * 1000) / 1000; // 0 → 1 within each second
  const size = Math.round(Math.max(36, L.u * 1.1) * (rm ? 1 : 1.25 - 0.25 * easeOut(Math.min(1, k * 3))));
  const y = Math.max(L.ins.top + size, L.y - 1.9 * L.u);
  ctx.save();
  ctx.font = `400 ${size}px ${DISPLAY_FONT}`; ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
  ctx.globalAlpha = rm ? 0.9 : 0.95 * (1 - Math.max(0, k - 0.7) / 0.3);
  ctx.fillStyle = THEM_COLOR; ctx.fillText(String(n), L.cx - 3, y);
  ctx.fillStyle = ME_COLOR; ctx.fillText(String(n), L.cx + 3, y);
  ctx.fillStyle = '#fff'; ctx.fillText(String(n), L.cx, y);
  ctx.restore();
}
export type RoundResult = { you: number | null; them: number | null; team: boolean };
/** Scores above each figure (or one team score), `age` ms after the result arrived. */
export function drawScoreTags(ctx: CanvasRenderingContext2D, L: Layout, r: RoundResult, age: number, minY = 0) {
  if (age < 0 || age > 2800) return;
  const pop = age < 160 ? 0.6 + (age / 160) * 0.5 : age < 260 ? 1.1 - ((age - 160) / 100) * 0.1 : 1;
  const fade = age > 2300 ? 1 - (age - 2300) / 500 : 1;
  const size = Math.round(Math.max(18, L.u * 0.5));
  const y = Math.max(minY + size, L.y - 1.95 * L.u);
  const tag = (x: number, label: string, color: string) => {
    ctx.save();
    ctx.translate(x, y); ctx.scale(pop, pop);
    ctx.font = `400 ${size}px ${DISPLAY_FONT}`; ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
    const w = ctx.measureText(label).width + size;
    ctx.globalAlpha = fade * 0.85; ctx.fillStyle = 'rgba(7,6,15,0.8)';
    ctx.beginPath(); ctx.roundRect(-w / 2, -size * 1.05, w, size * 1.45, size * 0.4); ctx.fill();
    ctx.strokeStyle = color; ctx.lineWidth = 2; ctx.stroke();
    ctx.globalAlpha = fade; ctx.fillStyle = color; ctx.fillText(label, 0, 0);
    ctx.restore();
  };
  if (r.team) {
    const s = [r.you, r.them].filter((v): v is number => v !== null);
    if (s.length) tag(L.cx, `TEAM ${Math.round(s.reduce((a, b) => a + b, 0) / s.length)}`, NET_COLOR);
    return;
  }
  const win = r.you !== null && r.them !== null && r.you !== r.them ? (r.you > r.them ? 'me' : 'them') : null;
  if (r.you !== null) tag(L.meX, `${win === 'me' ? '★ ' : ''}${r.you}`, ME_COLOR);
  if (r.them !== null) tag(L.themX, `${win === 'them' ? '★ ' : ''}${r.them}`, THEM_COLOR);
}

// ---------- balloon ----------
export type BalloonOpts = { alpha?: number; squash?: number; still?: boolean; r?: number };
/** Balloon at court position (bx, by) (units of u from the net and the shoulder line). */
export function drawBalloon(ctx: CanvasRenderingContext2D, L: Layout, bx: number, by: number, now: number, o: BalloonOpts = {}) {
  const u = L.u, r = (o.r ?? 0.42) * u, x = L.cx + bx * u, y = L.y + by * u;
  const prev = ctx.globalAlpha;
  ctx.save();
  ctx.globalAlpha = prev * (o.alpha ?? 1);
  const top = L.ins.top + 6;
  if (y + r < top) { // above the screen: a marker shows where it will come down
    ctx.fillStyle = NET_COLOR;
    ctx.beginPath(); ctx.moveTo(x, top); ctx.lineTo(x - 7, top + 11); ctx.lineTo(x + 7, top + 11); ctx.closePath(); ctx.fill();
    ctx.restore(); return;
  }
  // string
  const sway = o.still ? 0 : Math.sin(now / 260) * u * 0.06;
  ctx.strokeStyle = 'rgba(255,214,236,0.55)'; ctx.lineWidth = Math.max(1, u * 0.025);
  ctx.beginPath(); ctx.moveTo(x, y + r);
  ctx.bezierCurveTo(x + sway, y + r + u * 0.3, x - sway, y + r + u * 0.55, x + sway * 0.5, y + r + u * 0.8); ctx.stroke();
  // body, squashed for a moment after a hit
  const k = o.squash ?? 0;
  ctx.translate(x, y); ctx.scale(1 + 0.16 * k, 1.06 - 0.16 * k);
  const g = ctx.createRadialGradient(-r * 0.35, -r * 0.4, r * 0.1, 0, 0, r * 1.05);
  g.addColorStop(0, '#FFE4F3'); g.addColorStop(0.45, NET_COLOR); g.addColorStop(1, '#8A1457');
  ctx.fillStyle = 'rgba(255,61,165,0.22)';
  ctx.beginPath(); ctx.arc(0, 0, r * 1.45, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = g;
  ctx.beginPath(); ctx.arc(0, 0, r, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = '#FFD1EA'; ctx.lineWidth = Math.max(1, u * 0.03); ctx.stroke();
  ctx.fillStyle = 'rgba(255,255,255,0.75)';
  ctx.beginPath(); ctx.ellipse(-r * 0.38, -r * 0.42, r * 0.22, r * 0.12, -0.6, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = NET_COLOR; // knot
  ctx.beginPath(); ctx.moveTo(0, r * 0.92); ctx.lineTo(-r * 0.13, r * 1.12); ctx.lineTo(r * 0.13, r * 1.12); ctx.closePath(); ctx.fill();
  ctx.restore();
  ctx.globalAlpha = prev;
}
/** The balloon hitting the floor: a ring and a few shreds. age in ms. */
export function drawPop(ctx: CanvasRenderingContext2D, L: Layout, bx: number, by: number, age: number) {
  if (age < 0 || age > 700) return;
  const k = age / 700, u = L.u, x = L.cx + bx * u, y = L.y + by * u;
  const prev = ctx.globalAlpha;
  ctx.globalAlpha = prev * (1 - k);
  ctx.strokeStyle = NET_COLOR; ctx.lineWidth = Math.max(1, u * 0.06 * (1 - k));
  ctx.beginPath(); ctx.arc(x, y, u * (0.3 + 0.9 * easeOut(k)), 0, Math.PI * 2); ctx.stroke();
  ctx.fillStyle = '#FFD1EA';
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2 + 0.3, d = u * (0.4 + 1.1 * easeOut(k));
    ctx.fillRect(x + Math.cos(a) * d - 2, y + Math.sin(a) * d * 0.6 - 2 + u * 0.8 * k * k, 4, 4);
  }
  ctx.globalAlpha = prev;
}

export function flagEmoji(cc: string | null | undefined) {
  if (!cc || !/^[A-Z]{2}$/.test(cc)) return '🌍';
  return String.fromCodePoint(...[...cc].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65));
}

/** Canvas name plate (used in clips; the live app uses DOM plates). Confined to its half. */
export function drawPlate(ctx: CanvasRenderingContext2D, L: Layout, text: string, who: Who, size: number) {
  ctx.save();
  ctx.font = `400 ${size}px ${DISPLAY_FONT}`;
  const color = who === 'me' ? ME_COLOR : THEM_COLOR;
  const pad = size * 0.6, w = ctx.measureText(text).width + pad * 2, h = size * 1.9;
  const half = L.cx - 12 - L.ins.left;
  const scale = w > half ? half / w : 1;
  const ww = w * scale;
  const ax = who === 'me' ? L.meX : L.themX;
  const x = who === 'me' ? Math.min(Math.max(ax - ww / 2, L.ins.left), L.cx - 12 - ww) : Math.max(Math.min(ax - ww / 2, L.W - L.ins.right - ww), L.cx + 12);
  const y = L.plateY;
  ctx.fillStyle = 'rgba(7,6,15,0.72)'; ctx.strokeStyle = who === 'me' ? 'rgba(255,182,39,0.5)' : 'rgba(46,230,255,0.5)';
  ctx.lineWidth = 1.5;
  if (who === 'them') ctx.setLineDash([4, 3]);
  ctx.beginPath(); ctx.roundRect(x, y, ww, h * scale, (h * scale) / 2); ctx.fill(); ctx.stroke();
  ctx.setLineDash([]);
  ctx.translate(x + ww / 2, y + (h * scale) / 2); ctx.scale(scale, scale);
  ctx.fillStyle = color; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(text, 0, size * 0.05);
  ctx.restore();
}
