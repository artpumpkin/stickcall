import { BufferTarget, CanvasSource, Mp4OutputFormat, Output, QUALITY_HIGH, canEncodeVideo } from 'mediabunny';
import { copyPose, newPose, type Pose } from './pose';
import {
  DISPLAY_FONT, MONO_FONT, ME_COLOR, THEM_COLOR, buildBackground, drawBalloon, drawBurst, drawHat, drawScoreTags, drawEmojis, drawFigure, drawNet, drawPlate, flagEmoji, layout,
  type FloatingEmoji, type RoundResult,
} from './render';

export const SITE = 'stickcall.lachkar.me';
const FPS = 30;
const SIZE = 720;

type Sample = { t: number; me: Pose | null; them: Pose | null; ball: [number, number] | null };
export type ClipEvent = { t: number; kind: 'hf' } | { t: number; kind: 'emoji'; e: number; mine: boolean; dx: number }
  | { t: number; kind: 'score'; r: RoundResult };
export type Clip = { samples: Sample[]; events: ClipEvent[]; meFlag: string; themFlag: string; demo: boolean; meStyle: number; themStyle: number; meGear: number; themGear: number };

/** Keeps the last 12 s of both skeletons (coordinates only, never video). */
export class ClipRecorder {
  private samples: Sample[] = [];
  private events: ClipEvent[] = [];
  private lastT = 0;
  add(t: number, me: Pose | null, them: Pose | null, ball: [number, number] | null = null) {
    if (t - this.lastT < 1000 / FPS - 2) return;
    this.lastT = t;
    this.samples.push({ t, me: me ? copyPose(me) : null, them: them ? copyPose(them) : null, ball });
    while (this.samples.length && t - this.samples[0].t > 12_000) this.samples.shift();
    while (this.events.length && t - this.events[0].t > 12_000) this.events.shift();
  }
  event(e: ClipEvent) { this.events.push(e); }
  reset() { this.samples = []; this.events = []; }
  /** Window of `ms` milliseconds ending at `end`. */
  take(end: number, ms: number, meFlag: string, themFlag: string, demo: boolean, meStyle = 0, themStyle = 0, meGear = 0, themGear = 0): Clip | null {
    const samples = this.samples.filter((s) => s.t >= end - ms && s.t <= end);
    if (samples.length < FPS) return null;
    const t0 = samples[0].t;
    return {
      samples, meFlag, themFlag, demo, meStyle, themStyle, meGear, themGear,
      events: this.events.filter((e) => e.t >= t0 - 2000 && e.t <= end),
    };
  }
}

const CLIP_INSETS = { top: 120, bottom: 70, left: 28, right: 28 };
let bg: HTMLCanvasElement | null = null;
function drawClipFrame(ctx: CanvasRenderingContext2D, clip: Clip, t: number, s: Sample, combo: Map<number, number>) {
  const L = layout(SIZE, SIZE, CLIP_INSETS);
  bg ??= buildBackground(SIZE, SIZE, 1, L, 'clip');
  ctx.drawImage(bg, 0, 0);
  // net charge peaks around each high-five
  let charge = 0;
  for (const e of clip.events) if (e.kind === 'hf') { const d = Math.abs(t - e.t); if (d < 600) charge = Math.max(charge, 1 - d / 600); }
  drawNet(ctx, L, charge, t, false, true);
  if (s.me) { drawFigure(ctx, s.me, L.meX, L.y, L.u, true, 'me', 1, 0, clip.meStyle); drawHat(ctx, s.me, L.meX, L.y, L.u, true, 'me', clip.meGear & 7); }
  if (s.them) { drawFigure(ctx, s.them, L.themX, L.y, L.u, false, 'them', 1, 0, clip.themStyle); drawHat(ctx, s.them, L.themX, L.y, L.u, false, 'them', clip.themGear & 7); }
  if (s.ball) drawBalloon(ctx, L, s.ball[0], s.ball[1], t);
  for (const e of clip.events) if (e.kind === 'score') drawScoreTags(ctx, L, e.r, t - e.t, 104);
  for (const e of clip.events) if (e.kind === 'hf') drawBurst(ctx, L, L.cx, L.y + L.u * 0.4, t - e.t, { sparks: true, combo: combo.get(e.t), minY: 100 });
  const floats: FloatingEmoji[] = clip.events.filter((e) => e.kind === 'emoji').map((e) => {
    const x = e as Extract<ClipEvent, { kind: 'emoji' }>;
    return { e: x.e, mine: x.mine, t0: x.t, dx: x.dx };
  });
  drawEmojis(ctx, L, floats, t);
  drawPlate(ctx, L, `${clip.meFlag} YOU`, 'me', 18);
  drawPlate(ctx, L, `${clip.themFlag} ${clip.demo ? 'DEMO' : 'STRANGER'}`, 'them', 18);
  ctx.save();
  ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
  ctx.font = `400 40px ${DISPLAY_FONT}`;
  const w1 = ctx.measureText('STICK ').width, w2 = ctx.measureText('CALL').width, x0 = SIZE / 2 - (w1 + w2) / 2;
  ctx.textAlign = 'left';
  ctx.fillStyle = ME_COLOR; ctx.fillText('STICK', x0, 64);
  ctx.fillStyle = THEM_COLOR; ctx.fillText('CALL', x0 + w1, 64);
  ctx.textAlign = 'center';
  ctx.font = `500 16px ${MONO_FONT}`; ctx.fillStyle = 'rgba(244,241,255,0.62)';
  ctx.fillText(clip.demo ? 'HIGH-FIVED A DEMO PARTNER · NOT A REAL PERSON' : 'HIGH-FIVED A STRANGER AS A STICK FIGURE', SIZE / 2, 94);
  ctx.font = `500 20px ${MONO_FONT}`; ctx.fillStyle = 'rgba(244,241,255,0.85)';
  ctx.fillText(SITE, SIZE / 2, SIZE - 30);
  ctx.restore();
}

/** Fonts used on the canvas; never wait more than 1.5 s. */
export const fontsReady: Promise<unknown> = Promise.race([
  Promise.all([document.fonts.load(`400 32px Bungee`), document.fonts.load(`500 16px "JetBrains Mono"`)]),
  new Promise((r) => setTimeout(r, 1500)),
]).catch(() => {});

function frames(clip: Clip) {
  const t0 = clip.samples[0].t, t1 = clip.samples[clip.samples.length - 1].t;
  const n = Math.max(1, Math.floor(((t1 - t0) / 1000) * FPS));
  let j = 0;
  return Array.from({ length: n }, (_, i) => {
    const t = t0 + (i * 1000) / FPS;
    while (j < clip.samples.length - 1 && clip.samples[j + 1].t <= t) j++;
    return { t, s: clip.samples[j] };
  });
}

/** MP4 (H.264) through WebCodecs; falls back to MediaRecorder, then to a PNG still. */
export async function exportClip(clip: Clip, onProgress?: (p: number) => void): Promise<{ blob: Blob; ext: string }> {
  await fontsReady;
  const canvas = document.createElement('canvas');
  canvas.width = SIZE; canvas.height = SIZE;
  const ctx = canvas.getContext('2d')!;
  const list = frames(clip);
  // consecutive high-fives within 4 s show a combo count
  const combo = new Map<number, number>();
  let n = 0, prev = -1e9;
  for (const e of clip.events) if (e.kind === 'hf') { n = e.t - prev < 4000 ? n + 1 : 1; prev = e.t; combo.set(e.t, n); }
  const draw = (i: number) => { drawClipFrame(ctx, clip, list[i].t, list[i].s, combo); onProgress?.((i + 1) / list.length); };
  try {
    if (typeof VideoEncoder !== 'undefined' && (await canEncodeVideo('avc', { width: SIZE, height: SIZE, quality: QUALITY_HIGH }))) {
      const output = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target: new BufferTarget() });
      const source = new CanvasSource(canvas, { codec: 'avc', quality: QUALITY_HIGH });
      output.addVideoTrack(source, { frameRate: FPS });
      await output.start();
      for (let i = 0; i < list.length; i++) {
        draw(i);
        await source.add(i / FPS, 1 / FPS);
      }
      await output.finalize();
      const buf = (output.target as BufferTarget).buffer;
      if (buf) return { blob: new Blob([buf], { type: 'video/mp4' }), ext: 'mp4' };
    }
  } catch (e) { console.warn('webcodecs export failed', e); }
  try {
    const type = ['video/mp4;codecs=avc1', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm'].find((m) => MediaRecorder.isTypeSupported(m));
    if (type) {
      const stream = canvas.captureStream(FPS);
      const rec = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: 4_000_000 });
      const chunks: Blob[] = [];
      rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
      const done = new Promise<void>((r) => (rec.onstop = () => r()));
      rec.start();
      const start = performance.now();
      for (let i = 0; i < list.length; i++) {
        draw(i);
        const wait = start + (i * 1000) / FPS - performance.now();
        if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      }
      await new Promise((r) => setTimeout(r, 1000 / FPS)); // let the last frame land
      rec.requestData(); rec.stop(); await done;
      return { blob: new Blob(chunks, { type: type.split(';')[0] }), ext: type.includes('mp4') ? 'mp4' : 'webm' };
    }
  } catch (e) { console.warn('mediarecorder export failed', e); }
  const mid = list[Math.floor(list.length * 0.7)];
  drawClipFrame(ctx, clip, mid.t, mid.s, combo);
  const blob = await new Promise<Blob>((r) => canvas.toBlob((b) => r(b!), 'image/png'));
  return { blob, ext: 'png' };
}

export { flagEmoji, newPose };
