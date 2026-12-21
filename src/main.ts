import { BALL, ballAt, launch } from '../server/ball.js';
import { botPose } from '../server/bot.js';
import { ClipRecorder, SITE, exportClip, type Clip } from './clip';
import { Net, type ServerMsg } from './net';
import { PartnerStream, Tracker, copyPose, decode, encode, fromPoints, mirrorScore, newPose, type Pose } from './pose';
import { PROMPTS, TEAM_PROMPTS } from './prompts';
import { COUNTDOWN_MS, ROUND_FREEZE_MS, RoundScorer } from './rounds';
import { HATS, TRAILS, choose, myGear, needText, packGear, passport, recordHighFive, stampCount, unlocked, unpackGear, type Item } from './gear';
import {
  EMOJIS, EMOJI_NAMES, FIG_STYLES, clampStyle, MONO_FONT, NET_COLOR, OK_COLOR, THEM_COLOR, buildBackground, drawBalloon, drawBurst, drawCountdown, drawEmojis, drawFigure, drawGhost, drawPop, drawScoreTags, drawHat, drawTrail, TRAIL_MS, type RoundResult, type TrailPt,
  drawAmbient, drawNet, drawTether, flagEmoji, layout, screenPt, type BgVariant, type FloatingEmoji, type Insets, type Layout,
} from './render';

type State = 'landing' | 'loading' | 'preview' | 'waiting' | 'session' | 'ended' | 'error';
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const show = (el: string | HTMLElement, on: boolean) => (typeof el === 'string' ? $(el) : el).classList.toggle('hidden', !on);
const text = (id: string, t: string) => { const el = $(id); if (el.textContent !== t) el.textContent = t; };
const SHARE_TEXT = `I just high-fived a stranger as a stick figure 🦴✋`;
const RMQ = matchMedia('(prefers-reduced-motion: reduce)');
let RM = RMQ.matches;
RMQ.addEventListener?.('change', (e) => { RM = e.matches; });

const canvas = $<HTMLCanvasElement>('stage');
const ctx = canvas.getContext('2d', { alpha: false }) as CanvasRenderingContext2D;
const video = $<HTMLVideoElement>('cam');
const tracker = new Tracker(video);
const partner = new PartnerStream();
const them = newPose();
const demoA = newPose(), demoB = newPose(), ghost = newPose();
const rec = new ClipRecorder();

let state: State = 'landing';
let net: Net | null = null;
let seq = 0;
let myCountry: string | null = null;
let themCountry: string | null = null;
let demo = false;
let themGear = 0; // the partner's hat and trail (src/gear.ts); ours is in the passport
let myStyle = 0, themStyle = 0; // figure looks (index into FIG_STYLES); not stored between visits
let endsAt = 0, segTotal = 60, sessionStartAt = 0;
let hfN = 0, lastHfSent = 0, apartSince = 0, burstAt = -1e9, lastBurstAt = -1e9, combo = 0;
let charge = 0, vsUntil = 0;
// balloon rally: the flight comes from the server (or our own hit) and is computed locally each frame
type BallState = { x: number; y: number; vx: number; vy: number };
let ball: { s: BallState; t0: number } | null = null;
let ballHitAt = -1e9, myHitAt = 0, pendingHit = 0, rally = 0, bestRally = 0, popAt = -1e9, popX = 0;
// scored prompt rounds
const scorer = new RoundScorer(), scorerPrev = newPose(), frozenMe = newPose(), frozenThem = newPose();
let roundAt = 0, roundLive = false, freezeAt = -1e9, frozenHasThem = false, countSaid = 0;
let roundResult: RoundResult | null = null, resultAt = -1e9, roundsWon = 0, roundsPlayed = 0;
let floats: FloatingEmoji[] = [];
let readySince = 0, matchBlockedUntil = 0;
let mirrorEma = 0, mirrorHighSince = 0, lastMirrorHighlight = 0, bestMirror = 0, lastMirrorWrite = 0, lastMirrorPct = -1;
let highlightAt = 0, highlightTimer = 0;
let savedClip: Clip | null = null;
let clipBlob: { blob: Blob; ext: string } | null = null, clipUrl = '';
let endGen = 0;
let lastClipT = 0;
let leaving = false, upgradePending = false;
let findSentAt = 0, waitingSince = 0;
let starting = false;
const sentEvents = new Set<string>();

// ---------- canvas + quality ----------
let W = 0, H = 0, DPR = 1;
let tier = (navigator.hardwareConcurrency || 8) <= 4 || ((navigator as { deviceMemory?: number }).deviceMemory ?? 8) <= 4 ? 1 : 0;
const tierDpr = () => Math.min(tier === 0 ? 2 : tier === 1 ? 1.5 : 1, window.devicePixelRatio || 1);
function resize() {
  W = canvas.clientWidth || window.innerWidth; H = canvas.clientHeight || window.innerHeight;
  DPR = tierDpr();
  const cw = Math.round(W * DPR), ch = Math.round(H * DPR);
  if (canvas.width !== cw || canvas.height !== ch) { canvas.width = cw; canvas.height = ch; }
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  relayout();
}
let resizeQueued = false;
const queueResize = () => { if (resizeQueued) return; resizeQueued = true; requestAnimationFrame(() => { resizeQueued = false; resize(); }); };
window.addEventListener('resize', queueResize);
window.visualViewport?.addEventListener('resize', queueResize);
window.addEventListener('orientationchange', () => setTimeout(resize, 250));

// frame-time EMA steps the quality down (never up within a visit)
let ftEma = 16, slowFrames = 0, lastFrameT = 0;
function trackPerf(now: number) {
  const dt = now - lastFrameT; lastFrameT = now;
  if (dt <= 0 || dt > 200 || document.hidden) return;
  ftEma = ftEma * 0.95 + dt * 0.05;
  const limit = tier === 0 ? 22 : 30;
  if (tier < 2 && ftEma > limit) { if (++slowFrames > 90) { tier++; slowFrames = 0; ftEma = 16; resize(); } }
  else slowFrames = 0;
}

// ---------- safe area + layout ----------
const probe = document.createElement('div');
probe.style.cssText = 'position:fixed;visibility:hidden;pointer-events:none;padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)';
document.body.appendChild(probe);
function safe() {
  const s = getComputedStyle(probe);
  return { top: parseFloat(s.paddingTop) || 0, right: parseFloat(s.paddingRight) || 0, bottom: parseFloat(s.paddingBottom) || 0, left: parseFloat(s.paddingLeft) || 0 };
}
const landingEl = $('landing'), heroSpace = $('heroSpace'), dockEl = $('dock'), topbar = $('topbar'), bottombar = $('bottombar');
let L: Layout = layout(1, 1);
let bgL: Layout = L;
let landingVisible = true;
function heroInsets(rect: DOMRect): Insets {
  return { top: rect.top + 8, left: rect.left + 8, right: W - rect.right + 8, bottom: H - rect.bottom + 8 };
}
function computeInsets(): Insets {
  const sa = safe();
  const side = (n: number) => Math.max(8, n + 8);
  if (state === 'landing') {
    const r = heroSpace.getBoundingClientRect();
    landingVisible = r.bottom > 40;
    return heroInsets(r);
  }
  if (state === 'session') {
    const t = topbar.getBoundingClientRect(), b = bottombar.getBoundingClientRect();
    return { top: t.bottom + 10, bottom: Math.max(16, H - b.top + 10), left: side(sa.left), right: side(sa.right) };
  }
  if (state === 'loading' || state === 'preview' || state === 'waiting') {
    const d = dockEl.getBoundingClientRect();
    const docked = d.width > 0;
    if (docked && d.left > W * 0.45) return { top: Math.max(16, sa.top + 12), bottom: Math.max(16, sa.bottom + 12), left: side(sa.left), right: W - d.left + 12 };
    return { top: Math.max(16, sa.top + 16), bottom: docked ? H - d.top + 12 : 16, left: side(sa.left), right: side(sa.right) };
  }
  return { top: sa.top + 24, bottom: sa.bottom + 24, left: side(sa.left), right: side(sa.right) };
}
function relayout() {
  if (!W || !H) return;
  L = layout(W, H, computeInsets(), state === 'preview' ? 120 : 140);
  if (state === 'landing') {
    // background is laid out for the unscrolled page and shifted while scrolling
    const r = heroSpace.getBoundingClientRect(), st = landingEl.scrollTop;
    bgL = layout(W, H, heroInsets(new DOMRect(r.left, r.top + st, r.width, r.height)));
  } else bgL = L;
  placePlates();
}
new ResizeObserver(() => relayout()).observe(topbar);
new ResizeObserver(() => relayout()).observe(bottombar);
new ResizeObserver(() => relayout()).observe(dockEl);
let scrollQueued = false;
landingEl.addEventListener('scroll', () => {
  if (scrollQueued) return; scrollQueued = true;
  requestAnimationFrame(() => { scrollQueued = false; if (state === 'landing') { const r = heroSpace.getBoundingClientRect(); landingVisible = r.bottom > 40; L = layout(W, H, heroInsets(r)); scrollFx(); } });
}, { passive: true });
// scroll effects: progress bar, hero copy drifting away, sections revealing as they enter
function scrollFx() {
  const st = landingEl.scrollTop, max = landingEl.scrollHeight - landingEl.clientHeight;
  landingEl.style.setProperty('--sp', (max > 0 ? Math.min(1, st / max) : 0).toFixed(4));
  if (RM) return;
  landingEl.style.setProperty('--hk', Math.min(1, st / (H * 0.7 || 1)).toFixed(3));
  landingEl.style.setProperty('--hy', (Math.min(st, H) * 0.16).toFixed(1));
}
if (!RM && 'IntersectionObserver' in window) {
  const io = new IntersectionObserver((es) => { for (const e of es) if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } }, { root: landingEl, threshold: 0.08 });
  for (const sel of ['.band', '.band-head', '.board-wrap', '.carousel', '.flow > *', '.facts li', '.badges', '.faq details']) {
    landingEl.querySelectorAll<HTMLElement>(sel).forEach((el) => {
      if (sel !== '.band') { el.classList.add('rv'); if (sel.includes(' ')) el.style.setProperty('--i', String(Math.min(8, [...el.parentElement!.children].indexOf(el)))); }
      io.observe(el);
    });
  }
}
let lastScroll = 0, scrollVel = 0;

let bg: HTMLCanvasElement | null = null, bgKey = '';
function background(variant: BgVariant) {
  const key = `${W}x${H}@${DPR}:${variant}:${Math.round(bgL.floorY)}:${Math.round(bgL.cx)}`;
  if (key !== bgKey || !bg) { bg = buildBackground(W, H, DPR, bgL, variant); bgKey = key; }
  return bg;
}

// ---------- name plates ----------
const plates = $('plates'), plate1 = $('plate1'), plate2 = $('plate2');
function setPlates(meFlag: string, themFlag: string, name: string, sub: string) {
  text('plate1Flag', meFlag); text('plate2Flag', themFlag); text('plate2Name', name); text('plate2Sub', sub);
  plate2.classList.toggle('two', !!sub);
  placePlates();
}
function placePlates() {
  if (plates.classList.contains('hidden')) return;
  const halfMax = Math.max(60, L.cx - 12 - L.ins.left);
  for (const [el, who] of [[plate1, 'me'], [plate2, 'them']] as const) {
    el.style.maxWidth = `${halfMax}px`;
    const w = el.offsetWidth, h = el.offsetHeight;
    const ax = who === 'me' ? L.meX : L.themX;
    let x = ax - w / 2;
    x = who === 'me' ? Math.min(Math.max(x, L.ins.left), L.cx - 12 - w) : Math.max(Math.min(x, W - L.ins.right - w), L.cx + 12);
    let y = L.plateY;
    if (y + h > H - L.ins.bottom + 6) y = Math.max(L.ins.top, H - L.ins.bottom - h);
    el.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
  }
}

// ---------- screens ----------
const SCREENS: Record<string, State[]> = {
  landing: ['landing'], dock: ['loading', 'preview', 'waiting'], hud: ['session'], endcard: ['ended'], error: ['error'],
};
function setState(s: State, status = '') {
  const prev = state;
  state = s;
  for (const [id, states] of Object.entries(SCREENS)) {
    const on = states.includes(s), el = $(id), was = !el.classList.contains('hidden');
    show(el, on);
    if (on && !was && !RM) { el.classList.remove('enter'); void el.offsetWidth; el.classList.add('enter'); el.addEventListener('animationend', () => relayout(), { once: true }); }
  }
  show('cancel', s === 'waiting' || s === 'preview');
  show('checks', s === 'preview');
  show('styles', s === 'preview' || s === 'waiting');
  show('dockPassport', s === 'preview' || s === 'waiting');
  if (s === 'session' && ppDialog.open) ppDialog.close();
  show('steps', s === 'loading');
  show('progress', s === 'loading');
  show(plates, s === 'waiting' || s === 'session' || s === 'ended');
  if (status) text('statusText', status);
  if (s !== 'loading') text('statusSub', '');
  if (s === 'landing' || s === 'error') { tracker.stop(); }
  if (s === 'landing') { loadStats(); if (prev !== 'landing') requestAnimationFrame(() => $('start').focus({ preventScroll: true })); }
  if (s === 'ended') requestAnimationFrame(() => $('endTitle').focus({ preventScroll: true }));
  if (s === 'error') requestAnimationFrame(() => $('errTitle').focus({ preventScroll: true }));
  if (s === 'waiting') { waitingSince = performance.now(); setPlates(flagEmoji(myCountry), '🌍', 'Stranger', 'searching…'); }
  relayout();
}
function setStatus(t: string, sub?: string) { text('statusText', t); if (sub !== undefined) text('statusSub', sub); }
function ev(n: string, once = true) {
  if (once && sentEvents.has(n)) return;
  if (!net?.open) return; // try again on a later call instead of losing it
  sentEvents.add(n);
  send({ t: 'ev', n });
}
let txBytes = 0;
function send(m: Record<string, unknown>) { if (net?.open) txBytes += JSON.stringify(m).length; net?.send(m); }
let toastTimer = 0;
function toast(msg: string, ms = 2400) {
  const el = $('toast'); el.textContent = msg; show(el, true);
  el.classList.remove('hidden'); clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => show(el, false), ms);
}
function announce(msg: string) { const el = $('announce'); el.textContent = ''; setTimeout(() => { el.textContent = msg; }, 30); }

type ErrCode = 'CAMERA_BLOCKED' | 'NO_CAMERA' | 'IN_APP_BROWSER' | 'CAMERA' | 'CAMERA_LOST' | 'MODEL_LOAD' | 'PAUSED_24H';
function showError(code: ErrCode, title: string, body: string, opts: { copy?: boolean; steps?: string[] } = {}) {
  text('errCode', `ERR · ${code}`);
  text('errTitle', title);
  text('errText', body);
  const ol = $('errSteps'); ol.replaceChildren(...(opts.steps ?? []).map((s) => Object.assign(document.createElement('li'), { textContent: s })));
  show(ol, !!opts.steps?.length);
  show('errCopyRow', !!opts.copy);
  show('errRetry', code !== 'PAUSED_24H');
  starting = false; ($('start') as HTMLButtonElement).disabled = false;
  setState('error');
}

// ---------- landing stats ----------
let statsLoaded = false;
async function loadStats() {
  try {
    const s = await (await fetch(statsLoaded ? '/api/stats' : '/api/stats?visit=1', { cache: 'no-store' })).json();
    const first = !statsLoaded; statsLoaded = true;
    countTo('online', Number(s.online) || 0, first);
    countTo('hfTotal', Number(s.hf) || 0, first);
    const top = $('top');
    const list = (s.top ?? []).slice(0, 3) as { c: string; n: number }[];
    top.replaceChildren(...list.map((x) => Object.assign(document.createElement('span'), { textContent: `${flagEmoji(x.c)} ${x.n.toLocaleString()}` })));
    show(top, list.length > 0);
    renderBoard(s);
  } catch { /* offline */ }
}
type BoardRow = { c: string; hf: number; rally: number };
type BoardStats = { board?: BoardRow[]; best?: { n: number; a: string | null; b: string | null; demo: boolean } | null; you?: string | null };
function renderBoard(s: BoardStats) {
  const rows = s.board ?? [], you = s.you ?? myCountry;
  const el = (tag: string, cls: string, t: string) => Object.assign(document.createElement(tag), { className: cls, textContent: t });
  $('boardList').replaceChildren(...rows.map((r, i) => {
    const li = document.createElement('li');
    const cc = el('span', 'cc', `${flagEmoji(r.c)} ${regionName(r.c)}`);
    if (r.c === you) { li.className = 'you'; cc.appendChild(el('small', '', 'you')); }
    li.append(el('span', 'rk', String(i + 1)), cc, el('b', 'n', r.hf.toLocaleString()), el('span', 'ra', r.rally ? String(r.rally) : '–'));
    li.setAttribute('aria-label', `${i + 1}. ${regionName(r.c)}: ${r.hf} high-fives, best rally ${r.rally}`);
    return li;
  }));
  show('boardEmpty', rows.length === 0);
  const b = s.best;
  show('boardBest', !!b);
  if (b) text('boardBest', `🎈 Longest rally today: ${b.n} pass${b.n === 1 ? '' : 'es'}, ${flagEmoji(b.a)}${b.demo ? ' with a demo partner' : ` × ${flagEmoji(b.b)}`}`);
}
/** End card: where your country stands today. */
async function showRank(gen: number) {
  show('endRank', false);
  if (!myCountry) return;
  try {
    const s = (await (await fetch('/api/stats', { cache: 'no-store' })).json()) as BoardStats;
    if (gen !== endGen) return;
    const rows = s.board ?? [], i = rows.findIndex((r) => r.c === myCountry);
    if (i < 0) return;
    const el = $('endRank');
    el.replaceChildren(`${flagEmoji(myCountry)} ${regionName(myCountry)} is `, Object.assign(document.createElement('b'), { textContent: `#${i + 1}` }), ` today with ${rows[i].hf.toLocaleString()} high-fives`);
    show(el, true);
  } catch { /* offline */ }
}
function countTo(id: string, n: number, animate: boolean) {
  const el = $(id);
  if (!animate || RM || n < 2) { el.textContent = n.toLocaleString(); return; }
  const t0 = performance.now();
  const step = (t: number) => {
    const k = Math.min(1, (t - t0) / 600), e = 1 - Math.pow(1 - k, 3);
    el.textContent = Math.round(n * e).toLocaleString();
    if (k < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}
setInterval(() => { if (state === 'landing' && !document.hidden) loadStats(); }, 15_000);

// ---------- start ----------
const SELFTEST = new URLSearchParams(location.search).has('selftest');
const UA = navigator.userAgent;
const inApp = /Twitter|FBAN|FBAV|Instagram|Line\/|LinkedInApp|Snapchat|TikTok|musical_ly|; wv\)/i.test(UA);
const isIOS = /iPhone|iPad|iPod/i.test(UA) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const stepEls = Object.fromEntries([...document.querySelectorAll<HTMLElement>('#steps li')].map((li) => [li.dataset.step!, li]));
function stepState(name: string, st: 'pending' | 'active' | 'done') {
  const li = stepEls[name]; if (!li) return;
  li.classList.toggle('active', st === 'active'); li.classList.toggle('done', st === 'done');
}
function progress(p: number) { ($('progressBar') as HTMLElement).style.transform = `scaleX(${Math.max(0, Math.min(1, p)).toFixed(3)})`; }
const mb = (b: number) => (b / 1_048_576).toFixed(1);

tracker.onLost = () => {
  if (state === 'landing' || state === 'error') return;
  if (state === 'session' || state === 'waiting') { send({ t: 'leave' }); leaving = true; }
  showError('CAMERA_LOST', 'Camera stopped', 'Your camera was turned off or taken by another app. Close other apps that use it and try again.');
};

async function start() {
  if (starting) return;
  starting = true; ($('start') as HTMLButtonElement).disabled = true;
  if (SELFTEST) { tracker.fake = true; tracker.fakeUpper = new URLSearchParams(location.search).get('selftest') === 'upper'; }
  for (const s of ['camera', 'model', 'server']) stepState(s, 'pending');
  progress(0);
  setState('loading', 'Turning on your camera…');
  text('statusSub', 'Your browser will ask for camera access. Video never leaves your device.');
  if (!tracker.fake) {
    stepState('camera', 'active');
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw Object.assign(new Error('nomedia'), { name: 'NoMedia' });
      await tracker.startCamera();
    } catch (e) {
      const name = (e as Error).name;
      if (inApp || name === 'NoMedia') return showError('IN_APP_BROWSER', 'Open in your browser', `This app's built-in browser blocks the camera. Copy the link and open it in ${isIOS ? 'Safari' : 'Chrome'}.`, { copy: true });
      if (name === 'NotAllowedError' || name === 'SecurityError') {
        const steps = isIOS
          ? ['Tap “aA” in the address bar', 'Website Settings → Camera → Allow', 'Come back and tap Try again']
          : ['Tap the icon left of the address bar', 'Permissions → Camera → Allow', 'Come back and tap Try again'];
        return showError('CAMERA_BLOCKED', 'Camera blocked', 'Stick Call needs your camera to find your pose. The video is processed on your device and never uploaded.', { steps });
      }
      if (name === 'NotFoundError' || name === 'OverconstrainedError') return showError('NO_CAMERA', 'No camera found', 'Stick Call needs a camera to turn you into a stick figure. Try a phone or a laptop with a webcam.');
      return showError('CAMERA', 'Camera problem', 'Your camera could not start. Close other apps or tabs that use it, then try again.');
    }
    if (state !== 'loading') { starting = false; return; } // cancelled meanwhile
    stepState('camera', 'done'); progress(0.1);
    stepState('model', 'active');
    setStatus('Loading the pose model…', 'Downloaded once, then cached. Nothing is uploaded.');
    try {
      await tracker.loadModel(({ got, total }) => {
        progress(0.1 + 0.8 * (got / total));
        setStatus(`Loading the pose model… ${mb(got)} / ${mb(total)} MB`);
      });
    } catch { return showError('MODEL_LOAD', 'Could not load the model', 'The pose model did not download. Check your connection and try again.'); }
    if (state !== 'loading') { starting = false; return; }
    stepState('model', 'done');
  } else { stepState('camera', 'done'); stepState('model', 'done'); }
  progress(0.92);
  stepState('server', 'active');
  setStatus('Connecting…', '');
  if (!net) {
    net = new Net({ onMsg, onFrame, onOpen: () => { ev('camera'); }, onClose });
    net.connect();
  }
  progress(1); stepState('server', 'done');
  starting = false; ($('start') as HTMLButtonElement).disabled = false;
  readySince = 0;
  setState('preview', 'Step into view of your camera');
}

$('start').onclick = () => { start(); };
$('errRetry').onclick = () => { setState('landing'); start(); };
$('errHome').onclick = () => { setState('landing'); };
$('errCopy').onclick = async () => {
  const input = $<HTMLInputElement>('errUrl');
  try { await navigator.clipboard.writeText(input.value); } catch { input.select(); document.execCommand?.('copy'); }
  $('errCopy').textContent = 'Copied ✓'; setTimeout(() => { $('errCopy').textContent = 'Copy'; }, 1500);
};
$('cancel').onclick = () => { leaving = true; send({ t: 'leave' }); setState('landing'); };

// ---------- session controls ----------
let emojiAt = 0;
EMOJIS.forEach((e, i) => {
  const b = document.createElement('button');
  b.type = 'button'; b.textContent = e; b.setAttribute('aria-label', `Send ${EMOJI_NAMES[i]}`);
  b.onclick = () => {
    const now = performance.now();
    if (now - emojiAt < 300) return;
    emojiAt = now;
    send({ t: 'emoji', e: i });
    const f = { e: i, mine: true, t0: now, dx: (Math.random() - 0.5) * 0.8 };
    pushFloat(f); rec.event({ t: f.t0, kind: 'emoji', e: i, mine: true, dx: f.dx });
    b.disabled = true; setTimeout(() => { b.disabled = false; }, 400);
  };
  $('emojis').appendChild(b);
});
function pushFloat(f: FloatingEmoji) { floats.push(f); if (floats.length > 12) floats.shift(); }

const stayBtn = $<HTMLButtonElement>('stay');
function stayUi(mode: 'idle' | 'on' | 'asks' | 'max') {
  stayBtn.classList.toggle('on', mode === 'on');
  stayBtn.classList.toggle('asks', mode === 'asks');
  stayBtn.disabled = mode === 'max';
  stayBtn.textContent = mode === 'on' ? (demo ? 'Staying…' : 'Waiting for them…') : mode === 'asks' ? 'They want +60 · Tap' : mode === 'max' ? 'Max length' : 'Stay +60s';
}
stayBtn.onclick = () => { send({ t: 'stay' }); stayUi('on'); };
$('next').onclick = () => { leaving = true; send({ t: 'skip' }); goWaiting(); markFind(); };

const reportBtn = $<HTMLButtonElement>('report');
let reportArmed = 0, reportTimer = 0;
function resetReport() { reportArmed = 0; clearTimeout(reportTimer); reportBtn.classList.remove('armed'); reportBtn.querySelector('.rl')!.textContent = 'Report'; reportBtn.setAttribute('aria-label', 'Report'); }
reportBtn.onclick = () => {
  if (!reportArmed) {
    reportArmed = Date.now();
    reportBtn.classList.add('armed'); reportBtn.querySelector('.rl')!.textContent = 'Tap to confirm'; reportBtn.setAttribute('aria-label', 'Tap again to confirm report');
    reportTimer = window.setTimeout(resetReport, 3000);
    return;
  }
  resetReport();
  leaving = true;
  send({ t: 'report' });
};
const camBtn = $<HTMLButtonElement>('camCheck');
camBtn.onclick = () => { camCheck = !camCheck; camBtn.setAttribute('aria-pressed', String(camCheck)); camBtn.classList.toggle('on', camCheck); };
$('endCall').onclick = () => { leaving = true; send({ t: 'leave' }); setState('landing'); };
$('again').onclick = () => { send({ t: 'find' }); goWaiting(); markFind(); };
$('home').onclick = () => { leaving = true; send({ t: 'leave' }); setState('landing'); };
$('save').onclick = () => { if (clipBlob) { download(); ev('clip', false); toast('Clip saved'); } };
$('share').onclick = () => { shareClip(); };

// ---------- figure style picker ----------
const styleBtns = [...document.querySelectorAll<HTMLButtonElement>('#styles button')];
function setStyle(i: number, tell = true) {
  myStyle = clampStyle(i);
  styleBtns.forEach((b, k) => { b.setAttribute('aria-checked', String(k === myStyle)); b.tabIndex = k === myStyle ? 0 : -1; });
  if (tell) send({ t: 'style', s: myStyle });
}
styleBtns.forEach((b, i) => {
  b.onclick = () => setStyle(i);
  b.onkeydown = (e) => {
    const d = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
    if (!d) return;
    e.preventDefault();
    const n = (i + d + styleBtns.length) % styleBtns.length;
    setStyle(n); styleBtns[n].focus();
  };
});
setStyle(0, false);

// ---------- flag passport: stamps, hats and trails ----------
const ppDialog = $<HTMLDialogElement>('passport');
function renderPassport() {
  const n = stampCount();
  text('ppSum', `${passport.hf.toLocaleString()} high-five${passport.hf === 1 ? '' : 's'} · ${n} countr${n === 1 ? 'y' : 'ies'} stamped`);
  const stamps = Object.entries(passport.stamps).sort((a, b) => b[1] - a[1]);
  $('ppStamps').replaceChildren(...(stamps.length ? stamps.map(([cc, c]) => {
    const el = Object.assign(document.createElement('span'), { className: 'stamp', textContent: flagEmoji(cc) });
    el.title = `${regionName(cc)} · ${c}`; el.setAttribute('aria-label', `${regionName(cc)}, ${c} high-five${c === 1 ? '' : 's'}`);
    if (c > 1) el.appendChild(Object.assign(document.createElement('small'), { textContent: `×${c}` }));
    return el;
  }) : [Object.assign(document.createElement('span'), { className: 'pp-empty', textContent: 'No stamps yet: high-five a stranger to get their flag.' })]));
  const items = (id: string, list: Item[], kind: 'hat' | 'trail') => {
    const cur = passport[kind];
    $(id).replaceChildren(...list.map((it, i) => {
      const b = document.createElement('button'), open = unlocked(it);
      b.type = 'button'; b.setAttribute('role', 'radio'); b.setAttribute('aria-checked', String(i === cur));
      b.disabled = !open; b.className = 'pp-item';
      b.append(Object.assign(document.createElement('span'), { className: 'ic', textContent: it.icon }), Object.assign(document.createElement('b'), { textContent: it.name }));
      if (!open) b.append(Object.assign(document.createElement('small'), { textContent: `🔒 ${needText(it)}` }));
      b.onclick = () => {
        if (!choose(kind, i)) return;
        send({ t: 'gear', g: myGear() });
        renderPassport();
        ($(id).children[i] as HTMLElement).focus();
      };
      return b;
    }));
  };
  items('ppHats', HATS, 'hat');
  items('ppTrails', TRAILS, 'trail');
}
function openPassport() { renderPassport(); ppDialog.showModal(); }
for (const id of ['openPassport', 'dockPassport', 'endPassport']) $(id).onclick = openPassport;
ppDialog.addEventListener('click', (e) => { if (e.target === ppDialog) ppDialog.close(); }); // backdrop

function goWaiting() {
  partner.clear();
  setState('waiting', 'Finding a stranger…');
}
function markFind() { findSentAt = performance.now(); }

// ---------- network ----------
function onMsg(m: ServerMsg) {
  const now = performance.now();
  switch (m.t) {
    case 'hello':
      myCountry = m.country;
      if (myStyle) send({ t: 'style', s: myStyle });
      if (myGear()) send({ t: 'gear', g: myGear() });
      text('hfTotal', m.hf.toLocaleString());
      if (state === 'waiting') { send({ t: 'find' }); markFind(); }
      break;
    case 'stats':
      text('online', m.online.toLocaleString());
      text('hfTotal', m.hf.toLocaleString());
      break;
    case 'waiting':
      findSentAt = 0;
      break;
    case 'matched': {
      findSentAt = 0;
      if (state !== 'waiting' && !upgradePending) { send({ t: 'leave' }); break; } // arrived after Cancel/Home
      if (upgradePending && leaving) { upgradePending = false; break; } // our Next/Report crossed the upgrade: the server ends this one
      const upgraded = upgradePending;
      upgradePending = false; leaving = false;
      themCountry = m.country; demo = m.demo; themStyle = clampStyle(m.style); { const g = unpackGear(m.gear); themGear = packGear(g.hat, g.trail); }
      for (const k in trails) trails[k].length = 0;
      endsAt = Date.now() + m.endsIn; segTotal = m.endsIn / 1000; sessionStartAt = Date.now();
      hfN = 0; burstAt = -1e9; lastBurstAt = -1e9; combo = 0; floats = []; savedClip = null; highlightAt = 0; clearTimeout(highlightTimer);
      mirrorEma = 0; bestMirror = 0; lastMirrorPct = -1; promptCount = 0;
      ball = null; pendingHit = 0; rally = 0; bestRally = 0; popAt = -1e9; text('rallyCount', '0');
      roundsWon = 0; roundsPlayed = 0; roundResult = null; resultAt = -1e9; freezeAt = -1e9;
      partner.clear(); rec.reset();
      endGen++; revokeClip();
      text('hfCount', '0');
      stayUi('idle'); resetReport();
      clearTimeout(flashTimer); flashing = false;
      show('demoLine', demo);
      setPrompt(m.prompt);
      setState('session');
      setPlates(flagEmoji(myCountry), flagEmoji(themCountry), demo ? 'Demo partner' : 'Stranger', demo ? 'not a real person' : '');
      playVs(upgraded);
      ev('matched');
      break;
    }
    case 'prompt': setPrompt(m.i); break;
    case 'result': {
      if (state !== 'session' || m.i !== scorer.i) break;
      const team = TEAM_PROMPTS.has(m.i);
      roundResult = { you: m.you, them: m.them, team }; resultAt = now;
      rec.event({ t: now, kind: 'score', r: roundResult });
      roundsPlayed++;
      let msg: string;
      if (team) {
        const s = [m.you, m.them].filter((v): v is number => v !== null);
        const avg = s.length ? Math.round(s.reduce((a, b) => a + b, 0) / s.length) : 0;
        if (avg >= 60) roundsWon++;
        msg = avg >= 80 ? `Dream team! ${avg} 🤝` : avg >= 60 ? `Nice teamwork: ${avg}` : `Team score ${avg}`;
      } else if (m.you === null || m.them === null) {
        if (m.you !== null && m.you >= 50) roundsWon++;
        msg = `You scored ${m.you ?? 0}`;
      } else if (m.you > m.them) { roundsWon++; msg = `You win ${m.you}–${m.them}! 🏆`; }
      else if (m.you < m.them) msg = `They win ${m.them}–${m.you}`;
      else { roundsWon++; msg = `Tie at ${m.you}!`; }
      flashPrompt(msg, 2600); announce(msg);
      break;
    }
    case 'ball': {
      if (state !== 'session') break;
      if (m.rally !== rally) { rally = m.rally; bumpChip('rallyChip', 'rallyCount', rally); }
      if (m.by === 'you' && m.h && m.h === pendingHit) break; // our own hit is already flying
      ball = { s: { x: m.x, y: m.y, vx: m.vx, vy: m.vy }, t0: now };
      if (m.by === 'them') ballHitAt = now;
      break;
    }
    case 'drop': {
      if (state !== 'session') break;
      const p = ball ? ballAt(ball.s, (now - ball.t0) / 1000) : null;
      popAt = now; popX = p ? p.x : 0; ball = null; pendingHit = 0;
      bestRally = Math.max(bestRally, m.rally);
      rally = 0; text('rallyCount', '0');
      if (m.rally >= 3) { flashPrompt(`Rally of ${m.rally}! 🎈`); announce(`Rally of ${m.rally}`); }
      if (m.rally >= 5) markHighlight(now);
      break;
    }
    case 'style': themStyle = clampStyle(m.s); break;
    case 'gear': { const g = unpackGear(m.g); themGear = packGear(g.hat, g.trail); break; }
    case 'emoji': {
      const f = { e: m.e, mine: false, t0: now, dx: (Math.random() - 0.5) * 0.8 };
      pushFloat(f); rec.event({ t: now, kind: 'emoji', e: m.e, mine: false, dx: f.dx });
      break;
    }
    case 'stay': if (state === 'session' && !stayBtn.classList.contains('on')) stayUi('asks'); announce('Your partner wants 60 more seconds'); break;
    case 'extended':
      endsAt = Date.now() + m.endsIn; segTotal = m.endsIn / 1000;
      stayUi('idle');
      flashPrompt('+60 seconds!');
      announce('Call extended by 60 seconds');
      break;
    case 'hf':
      if (roundLive) scorer.highFive();
      hfN = m.n;
      for (const it of recordHighFive(demo ? null : themCountry)) toast(`Unlocked: ${it.icon} ${it.name}! Pick it in your passport.`, 3200);
      combo = now - lastBurstAt < 4000 ? combo + 1 : 1;
      burstAt = lastBurstAt = now;
      bumpHf();
      text('hfTotal', m.total.toLocaleString());
      rec.event({ t: now, kind: 'hf' });
      markHighlight(now);
      navigator.vibrate?.([30, 40, 60]);
      if (!RM) { canvas.classList.remove('shake'); void canvas.offsetWidth; canvas.classList.add('shake'); }
      announce(combo > 1 ? `High five! ${combo} in a row` : 'High five!');
      break;
    case 'ended':
      if (m.reason === 'upgrade') { upgradePending = true; break; }
      if (m.reason === 'you_left' && leaving) { leaving = false; break; }
      if (state === 'waiting' && !leaving) { send({ t: 'find' }); markFind(); break; } // a session we thought we had left really ended now
      if (state !== 'session') break;
      if (m.reason === 'time') ev('completed', false);
      endCard(m.reason === 'time' ? 'time' : 'left');
      break;
    case 'reported':
      leaving = false;
      goWaiting(); setStatus('Thanks, reported. Finding someone new…');
      toast('Reported. Thanks for keeping it friendly.');
      send({ t: 'find' }); markFind();
      break;
    case 'error':
      if (m.code === 'rate') { matchBlockedUntil = performance.now() + 20_000; readySince = 0; setState('preview', 'Slow down a little: matching resumes in 20 seconds'); }
      if (m.code === 'cooldown') showError('PAUSED_24H', 'Paused for today', 'Several people reported this connection, so new calls are paused for 24 hours. If you share a network (school, office, mobile carrier), someone else may have caused this.');
      if (m.code === 'max_length') { stayUi('max'); flashPrompt('That is the longest a call can run'); }
      break;
  }
}
function onFrame(buf: ArrayBuffer) {
  if (state !== 'session') return;
  const d = decode(buf, them);
  if (d) partner.push(d.pose, performance.now(), d.seq);
}
function onClose() {
  upgradePending = false;
  if (state === 'session') endCard('lost');
  else if (state === 'waiting') { readySince = 0; setState('preview', 'Reconnecting…'); }
}

// 15 Hz sender; seq advances every tick so the receiver can rebuild our clock across gaps
let txShown = 0, lastTxAt = performance.now();
setInterval(() => {
  seq = Math.floor(performance.now() / (1000 / 15)) & 0xffff; // a clock, so throttled timers can't make it drift
  if (state === 'session' && tracker.has && !document.hidden && net?.open) { net.sendFrame(encode(tracker.pose, seq)); txBytes += 140; }
  const now = performance.now();
  if (now - lastTxAt >= 1000) {
    const rate = txBytes / ((now - lastTxAt) / 1000) / 1024;
    txBytes = 0; lastTxAt = now;
    if (state === 'session' && Math.abs(rate - txShown) > 0.05) { txShown = rate; text('telemetry', `TX ▲ ${rate.toFixed(1)} KB/s · VIDEO 0 B · AUDIO 0 B`); }
  }
  // watchdog: a find that got no answer is sent again
  if (state === 'waiting' && findSentAt && now - findSentAt > 3000 && net?.open) { send({ t: 'find' }); markFind(); }
}, 1000 / 15);

// ---------- prompts ----------
let currentPrompt = '', promptCount = 0, flashTimer = 0, flashing = false;
function setPrompt(i: number) {
  currentPrompt = PROMPTS[i] ?? '';
  promptCount++;
  text('promptNo', `Round ${String(promptCount).padStart(2, '0')} · ${TEAM_PROMPTS.has(i) ? 'together' : 'versus'}`);
  scorer.start(i); roundAt = performance.now(); roundLive = true; countSaid = 0;
  if (flashing) return; // shown when the flash ends
  const el = $('prompt'); el.textContent = currentPrompt;
  const box = $('promptBox');
  if (!RM) { box.classList.add('pop'); setTimeout(() => box.classList.remove('pop'), 260); }
}
function flashPrompt(t: string, ms = 1500) {
  clearTimeout(flashTimer); flashing = true;
  $('prompt').textContent = t; $('promptBox').classList.add('flash');
  flashTimer = window.setTimeout(() => { flashing = false; $('prompt').textContent = currentPrompt; $('promptBox').classList.remove('flash'); }, ms);
}
function bumpChip(chipId: string, countId: string, n: number) {
  const chip = $(chipId);
  $(countId).textContent = String(n);
  if (RM) return;
  chip.classList.remove('bump'); void chip.offsetWidth; chip.classList.add('bump');
  setTimeout(() => chip.classList.remove('bump'), 450);
}
function bumpHf() {
  const chip = $('hfChip'), b = $('hfCount');
  b.textContent = String(hfN);
  if (RM) return;
  chip.classList.remove('bump'); void chip.offsetWidth; chip.classList.add('bump');
  setTimeout(() => chip.classList.remove('bump'), 450);
}

// ---------- VS intro ----------
const vs = $('vs');
let vsTimer = 0;
function playVs(upgraded: boolean) {
  text('vsMe', flagEmoji(myCountry)); text('vsThem', flagEmoji(themCountry));
  text('vsThemName', demo ? 'Demo partner' : 'Stranger'); text('vsThemSub', demo ? 'not a real person' : upgraded ? 'a real person joined!' : '');
  show(vs, true); vs.classList.remove('play'); void vs.offsetWidth; vs.classList.add('play');
  vsUntil = performance.now() + 800;
  clearTimeout(vsTimer); vsTimer = window.setTimeout(() => { show(vs, false); vs.classList.remove('play'); }, 1150);
  announce(demo ? 'Matched with a demo partner, not a real person' : `Matched with a stranger${themCountry ? ` from ${regionName(themCountry)}` : ''}`);
}
function regionName(cc: string) { try { return new Intl.DisplayNames(['en'], { type: 'region' }).of(cc) ?? cc; } catch { return cc; } }

// ---------- highlights + clips ----------
function markHighlight(now: number) {
  highlightAt = now;
  clearTimeout(highlightTimer);
  highlightTimer = window.setTimeout(() => {
    highlightTimer = 0;
    const c = rec.take(highlightAt + 2000, 8000, flagEmoji(myCountry), flagEmoji(themCountry), demo, myStyle, themStyle, myGear(), themGear);
    if (c) savedClip = c;
  }, 2000);
}
function revokeClip() { if (clipUrl) { URL.revokeObjectURL(clipUrl); clipUrl = ''; } clipBlob = null; }

const END_COPY = {
  time: { eyebrow: 'Round over', title: "Time's up" },
  left: { eyebrow: 'They left', title: 'Stranger left' },
  lost: { eyebrow: 'Connection lost', title: 'Signal dropped' },
};
async function endCard(kind: keyof typeof END_COPY) {
  const gen = ++endGen;
  const secs = Math.max(0, Math.round((Date.now() - sessionStartAt) / 1000));
  setState('ended');
  text('endEyebrow', END_COPY[kind].eyebrow);
  text('endTitle', kind === 'time' && hfN ? `${hfN} high-five${hfN > 1 ? 's' : ''}!` : kind === 'time' && bestRally >= 3 ? `Rally of ${bestRally}!` : END_COPY[kind].title);
  countTo('statHf', hfN, true);
  text('statMirror', roundsPlayed ? `${roundsWon}/${roundsPlayed}` : '–');
  bestRally = Math.max(bestRally, rally); ball = null;
  text('statRally', String(bestRally));
  text('statTime', `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`);
  showRank(gen);
  const vid = $<HTMLVideoElement>('clipVideo'), img = $<HTMLImageElement>('clipImg');
  vid.removeAttribute('src'); vid.load(); img.removeAttribute('src');
  ($('share') as HTMLButtonElement).disabled = true; ($('save') as HTMLButtonElement).disabled = true;
  revokeClip();
  const bar = $('clipProgressBar'), barWrap = $('clipProgress');
  bar.style.transform = 'scaleX(0)';
  // a high-five in the last 2 s is newer than the saved highlight: take the latest window instead
  if (highlightTimer) { clearTimeout(highlightTimer); highlightTimer = 0; savedClip = null; }
  const clip = savedClip ?? rec.take(lastClipT, 8000, flagEmoji(myCountry), flagEmoji(themCountry), demo, myStyle, themStyle, myGear(), themGear);
  if (!clip) { text('clipStatus', 'Too short for a clip this time.'); show(barWrap, false); return; }
  text('clipStatus', 'Rendering your clip…'); show(barWrap, true);
  exporting = true;
  try {
    const out = await exportClip(clip, (p) => { if (gen === endGen) { bar.style.transform = `scaleX(${p.toFixed(3)})`; text('clipStatus', `Rendering your clip… ${Math.round(p * 100)}%`); } });
    if (gen !== endGen || state !== 'ended') return;
    clipBlob = out;
    clipUrl = URL.createObjectURL(out.blob);
    if (out.ext === 'png') img.src = clipUrl; else { vid.src = clipUrl; vid.play().catch(() => {}); }
    text('clipStatus', ''); show(barWrap, false);
    ($('share') as HTMLButtonElement).disabled = false; ($('save') as HTMLButtonElement).disabled = false;
  } catch {
    if (gen === endGen) { text('clipStatus', 'Could not make a clip on this browser.'); show(barWrap, false); }
  } finally { exporting = false; }
}
let exporting = false;

function clipName() {
  const d = new Date(), p = (n: number) => String(n).padStart(2, '0');
  return `stickcall-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}.${clipBlob?.ext ?? 'mp4'}`;
}
function download() {
  if (!clipBlob || !clipUrl) return;
  const a = document.createElement('a');
  a.href = clipUrl; a.download = clipName();
  document.body.appendChild(a); a.click(); a.remove();
}
async function shareClip() {
  if (!clipBlob) return;
  const file = new File([clipBlob.blob], clipName(), { type: clipBlob.blob.type });
  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], text: `${SHARE_TEXT} https://${SITE}` });
      ev('share', false);
    } catch (e) { if ((e as Error).name !== 'AbortError') { download(); toast('Saved. Share it from your downloads.'); } }
    return;
  }
  // desktop: save the clip and open a pre-filled post (no await before window.open, so it isn't blocked)
  window.open(`https://x.com/intent/post?text=${encodeURIComponent(SHARE_TEXT)}&url=${encodeURIComponent(`https://${SITE}`)}`, '_blank', 'noopener');
  download();
  toast('Clip saved: attach it to your post');
  ev('share', false);
}

// ---------- per-frame ----------
/** Smallest distance between your wrists and theirs (screen px), and whether it counts as touching. */
function contact(a: Pose, aMirror: boolean, ax: number, b: Pose, bMirror: boolean, bx: number, Lx: Layout): { d: number; touch: boolean; pa: [number, number]; pb: [number, number] } {
  let best = Infinity, touch = false, pa: [number, number] = [0, 0], pb: [number, number] = [0, 0];
  for (const i of [15, 16]) {
    if (!a.v[i]) continue;
    const p1 = screenPt(a, i, ax, Lx.y, Lx.u, aMirror);
    for (const j of [15, 16]) {
      if (!b.v[j]) continue;
      const p2 = screenPt(b, j, bx, Lx.y, Lx.u, bMirror);
      const d = Math.hypot(p1[0] - p2[0], p1[1] - p2[1]);
      if (d < best) { best = d; pa = p1; pb = p2; }
      if (d < 0.8 * Lx.u && Math.abs((p1[0] + p2[0]) / 2 - Lx.cx) < 1.1 * Lx.u) touch = true;
    }
  }
  return { d: best, touch, pa, pb };
}

let attractBurstAt = -1e9, attractCooldown = 0, endFrameSkip = false;
function frame(now: number) {
  requestAnimationFrame(frame);
  if (document.hidden) return;
  trackPerf(now);
  if (state === 'ended') { endFrameSkip = !endFrameSkip; if (endFrameSkip) return; } // 30 fps behind the card
  if (tracker.fake) tracker.setFake(botPose(now / 1000, 4));
  if (tracker.ready && state !== 'landing' && state !== 'error' && (!exporting || (now | 0) % 4 === 0)) tracker.tick(now);
  const still = RM || tier === 2;

  if (state === 'landing' || state === 'error') {
    ctx.fillStyle = '#07060F'; ctx.fillRect(0, 0, W, H);
    const st = state === 'landing' ? landingEl.scrollTop : 0, shift = Math.min(st, H);
    ctx.drawImage(background(state === 'landing' ? 'landing' : 'plain'), 0, -shift, W, H);
    if (state === 'landing') {
      scrollVel += (st - lastScroll - scrollVel) * 0.25; lastScroll = st;
      drawAmbient(ctx, W, H, now, { scroll: st, vel: scrollVel, floorY: bgL.floorY, tier, still: RM });
    }
    if (state === 'landing' && !landingVisible) return;
    const LL = state === 'landing' ? L : layout(W, H, { top: H * 0.1, bottom: H * 0.1, left: 16, right: 16 });
    const t = RM ? 7.3 : now / 1000;
    fromPoints(botPose(t, 0.3), demoA); fromPoints(botPose(t, 0.3), demoB);
    const c = contact(demoA, true, LL.meX, demoB, false, LL.themX, LL);
    const chargeT = Number.isFinite(c.d) ? Math.max(0, Math.min(1, 1 - (c.d - 0.8 * LL.u) / (1.5 * LL.u))) : 0;
    charge += (chargeT - charge) * 0.2;
    const a = state === 'error' ? 0.35 : 1;
    drawNet(ctx, LL, Math.max(charge, attractGlow(now)), now, still, tier < 2, a);
    if (state === 'landing') drawTether(ctx, c.pa, c.pb, charge);
    fig(demoA, LL.meX, LL.y, LL.u, true, 'me', 0.95 * a, 0, 0, now);
    const look = RM ? 0 : Math.floor(now / 8000); // shows off the looks and the hats
    fig(demoB, LL.themX, LL.y, LL.u, false, 'them', 0.95 * a, look % FIG_STYLES.length, packGear(1 + (look % (HATS.length - 1)), 0), now);
    if (state === 'landing' && !RM) {
      if (c.touch && now > attractCooldown) { attractBurstAt = now; attractCooldown = now + 4000; }
      drawBurst(ctx, LL, (c.pa[0] + c.pb[0]) / 2 || LL.cx, (c.pa[1] + c.pb[1]) / 2 || LL.y, now - attractBurstAt, { sparks: tier === 0, minY: LL.ins.top });
    }
    return;
  }

  ctx.drawImage(background(state === 'loading' || state === 'preview' ? 'plain' : 'court'), 0, 0, W, H);

  if (state === 'loading') { drawNet(ctx, L, 0, now, true, false, 0.2); return; }

  if (state === 'preview') {
    const inFrame = tracker.inFrame, aspect = tracker.fake ? 0 : tracker.aspect;
    // where "you" are drawn: over your body in the camera guide, or centred when there is no camera image
    let ax = L.cx, ay = L.y, u = L.u * 1.1, tooClose = false;
    if (aspect) {
      // camera guide: your own picture, mirrored and tinted, with the outline to line up with
      const ins = L.ins, aw = Math.max(1, W - ins.left - ins.right), ah = Math.max(1, H - ins.top - ins.bottom);
      const ph = Math.min(ah, aw / aspect, 620), pw = ph * aspect, px = ins.left + (aw - pw) / 2, py = ins.top + (ah - ph) / 2;
      const g = drawCamGuide(px, py, pw, ph, aspect, now, false, inFrame);
      tooClose = g.tooClose;
      if (tracker.has) { ax = g.ax; ay = g.ay; u = g.u; }
    } else {
      // no camera image (test mode): frame zone + ghost guide
      ctx.save();
      ctx.strokeStyle = 'rgba(244,241,255,0.12)'; ctx.lineWidth = 1.5; ctx.setLineDash([8, 8]);
      ctx.beginPath(); ctx.roundRect(L.cx - 2.6 * u, L.y - 1.8 * u, 5.2 * u, 5.6 * u, 24); ctx.stroke();
      ctx.restore();
      fromPoints(botPose(12, 0), ghost);
      if (!inFrame) drawGhost(ctx, ghost, L.cx, L.y, u, true, NET_COLOR, 0.28, still ? 0 : -now / 60);
      if (tracker.has) fig(tracker.pose, L.cx, L.y, u, true, 'me', 1, myStyle, myGear(), now);
    }
    updateChecks();
    if (inFrame) {
      readySince ||= now;
      ev('ready');
      const k = Math.min(1, (now - readySince) / 800);
      // hold arc around the head
      const hx = ax - tracker.pose.x[0] * u, hy = ay + tracker.pose.y[0] * u;
      ctx.save(); ctx.strokeStyle = OK_COLOR; ctx.lineWidth = 3; ctx.lineCap = 'round';
      ctx.beginPath(); ctx.arc(hx, hy, u * 0.62, -Math.PI / 2, -Math.PI / 2 + (RM ? 1 : k) * Math.PI * 2); ctx.stroke(); ctx.restore();
      if (now < matchBlockedUntil) setStatus('Looking good. Matching resumes shortly…');
      else if (now - readySince > 800 && net?.open) { send({ t: 'find' }); markFind(); goWaiting(); }
      else setStatus('Looking good. Hold still…');
    } else {
      readySince = 0;
      setStatus(net && !net.open ? 'Reconnecting…'
        : tooClose ? 'Too close. Move back or tilt your screen until your shoulders fit the outline'
        : !tracker.has ? (aspect ? 'Line yourself up with the outline' : 'Step into view of your camera')
        : aspect ? 'Now raise a hand into one of the circles' : 'Step back until both shoulders and a hand show');
    }
    return;
  }

  // waiting, session, ended
  const dim = state === 'ended' ? 0.5 : 1;
  let haveThem = false;
  if (state === 'session' || state === 'ended') haveThem = partner.sample(now, them);
  // net charge from the closest pair of hands
  let c = { d: Infinity, touch: false, pa: [0, 0] as [number, number], pb: [0, 0] as [number, number] };
  if (state === 'session' && tracker.has && haveThem) c = contact(tracker.pose, true, L.meX, them, false, L.themX, L);
  const chargeT = Number.isFinite(c.d) ? Math.max(0, Math.min(1, 1 - (c.d - 0.8 * L.u) / (1.5 * L.u))) : 0;
  charge += (chargeT - charge) * 0.2;
  const forced = now < vsUntil || now - burstAt < 250 ? 1 : 0;
  drawNet(ctx, L, Math.max(charge, forced), now, still || state === 'waiting' && RM, tier < 2, dim);
  if (state === 'session') drawTether(ctx, c.pa, c.pb, charge);
  const frozen = state === 'session' && now - freezeAt < 900; // the snapshot holds for a moment after the freeze
  if (frozen) fig(frozenMe, L.meX, L.y, L.u, true, 'me', dim, myStyle, myGear(), now);
  else if (tracker.has) fig(tracker.pose, L.meX, L.y, L.u, true, 'me', dim, myStyle, myGear(), now);

  if (state === 'waiting') {
    fromPoints(botPose((RM ? 0 : now / 1000) * 0.35, 0.6), ghost);
    const a = RM ? 0.35 : 0.25 + 0.1 * Math.sin(now / 286);
    drawGhost(ctx, ghost, L.themX, L.y, L.u, false, THEM_COLOR, a, still ? 0 : -now / 50);
    const secs = Math.floor((now - waitingSince) / 1000);
    const elapsed = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
    if (!/^Thanks/.test($('statusText').textContent || '') || secs > 3) {
      setStatus('Finding a stranger…', secs >= 6 ? `${elapsed} · Quiet right now: a demo partner joins if nobody shows up.` : `${elapsed} · Matching you with someone random`);
    }
    return;
  }

  if (frozen ? frozenHasThem : haveThem) fig(frozen ? frozenThem : them, L.themX, L.y, L.u, false, 'them', dim, themStyle, themGear, now);
  if (state === 'session') {
    const sub = demo ? 'not a real person' : haveThem ? '' : 'out of frame…';
    if ($('plate2Sub').textContent !== sub) setPlates(flagEmoji(myCountry), flagEmoji(themCountry), demo ? 'Demo partner' : 'Stranger', sub);
  }
  let bp: BallState | null = null;
  if (state === 'session') {
    if (ball) {
      bp = ballAt(ball.s, (now - ball.t0) / 1000);
      if (bp.y > BALL.floor) bp.y = BALL.floor; // rests on the floor until the server calls the drop
      else if (tracker.has && bp.x < BALL.side && now - myHitAt > 350) tryHit(bp, now);
      drawBalloon(ctx, L, bp.x, bp.y, now, { squash: Math.max(0, 1 - (now - ballHitAt) / 220), still: RM });
    }
    drawPop(ctx, L, popX, BALL.floor, now - popAt);
  }
  drawBurst(ctx, L, L.cx, L.y + L.u * 0.4, now - burstAt, { rm: RM, sparks: tier === 0, combo, minY: L.ins.top, wash: true });
  floats = floats.filter((f) => now - f.t0 < 1800);
  drawEmojis(ctx, L, floats, now, RM, DPR);

  if (state !== 'session') return;
  drawCallCamCheck(now, frozen);
  rec.add(now, tracker.has ? tracker.pose : null, haveThem ? them : null, bp ? [bp.x, bp.y] : null);
  lastClipT = now;

  if (!c.touch) apartSince ||= now;
  else if (apartSince && now - apartSince > 250 && now - lastHfSent > 1200) { lastHfSent = now; apartSince = 0; send({ t: 'hf' }); }
  else apartSince = 0;

  const score = tracker.has && haveThem ? mirrorScore(tracker.pose, them) : null;
  if (score === null) { writeMirror(-1, now); mirrorHighSince = 0; }
  else {
    mirrorEma = mirrorEma * 0.85 + score * 0.15;
    bestMirror = Math.max(bestMirror, mirrorEma);
    writeMirror(mirrorEma, now);
    if (mirrorEma > 0.9) {
      mirrorHighSince ||= now;
      if (now - mirrorHighSince > 1000 && now - lastMirrorHighlight > 5000) { lastMirrorHighlight = now; markHighlight(now); flashPrompt('Perfect mirror! 🪞'); }
    } else mirrorHighSince = 0;
  }

  // scored round: play, 3-2-1, freeze, send our score
  if (roundLive) {
    const el = now - roundAt, msLeft = ROUND_FREEZE_MS - el;
    scorer.frame(tracker.has ? tracker.pose : null, score, msLeft <= COUNTDOWN_MS, scorerPrev);
    drawCountdown(ctx, L, msLeft, RM);
    const n = Math.ceil(msLeft / 1000);
    if (n <= 3 && n >= 1 && n !== countSaid) { countSaid = n; announce(String(n)); }
    if (msLeft <= 0) {
      roundLive = false;
      send({ t: 'score', i: scorer.i, v: scorer.score(mirrorEma) });
      freezeAt = now;
      if (tracker.has) copyPose(tracker.pose, frozenMe);
      frozenHasThem = haveThem; if (haveThem) copyPose(them, frozenThem);
      markHighlight(now);
      if (!RM) { canvas.classList.remove('shake'); void canvas.offsetWidth; canvas.classList.add('shake'); }
    }
  }
  if (now - freezeAt < 160 && !RM) { ctx.fillStyle = `rgba(255,255,255,${(0.35 * (1 - (now - freezeAt) / 160)).toFixed(3)})`; ctx.fillRect(0, 0, W, H); }
  if (roundResult) drawScoreTags(ctx, L, roundResult, now - resultAt, L.ins.top);

  const left = Math.max(0, Math.ceil((endsAt - Date.now()) / 1000));
  const tEl = $('timer');
  if (tEl.textContent !== String(left)) {
    tEl.textContent = String(left);
    const wrap = $('timerWrap');
    wrap.classList.toggle('low', left <= 10);
    ($('timerRing') as unknown as SVGCircleElement).style.strokeDashoffset = String(100 * (1 - Math.min(1, left / Math.max(1, segTotal))));
    if (left <= 10 && left > 0 && !RM) { wrap.classList.remove('tick'); void wrap.offsetWidth; wrap.classList.add('tick'); }
    if (left === 30 || left === 10) announce(`${left} seconds left`);
  }
}
/** Your own camera picture (mirrored, tinted, never sent) with the outline to line up with and your figure on top.
 *  `mini` is the small in-call version. Returns where the figure was drawn and whether you sit too close. */
function drawCamGuide(px: number, py: number, pw: number, ph: number, aspect: number, now: number, mini: boolean, ok: boolean) {
  const t = Math.min(0.37, 0.5 * aspect) * ph; // ideal shoulder width on screen
  const f = tracker.frame, r = mini ? 14 : 24, k = mini ? Math.max(0.5, ph / 420) : 1;
  const tooClose = tracker.has ? f.cut || f.sw * ph > t * 1.45 : now - tracker.faceOnlyAt < 600;
  const ax = px + (1 - f.cx) * pw, ay = py + f.cy * ph, u = f.unit * ph;
  ctx.save();
  ctx.beginPath(); ctx.roundRect(px, py, pw, ph, r); ctx.clip();
  ctx.fillStyle = '#0E0B1F'; ctx.fillRect(px, py, pw, ph);
  if (tracker.aspect) {
    ctx.save();
    ctx.globalAlpha = 0.62; ctx.translate(px + pw, py); ctx.scale(-1, 1);
    try { ctx.drawImage(video, 0, 0, pw, ph); } catch { /* frame not ready */ }
    ctx.restore();
    if (tier < 2) { ctx.globalCompositeOperation = 'color'; ctx.fillStyle = '#5B4BA8'; ctx.fillRect(px, py, pw, ph); ctx.globalCompositeOperation = 'source-over'; }
  }
  // the outline: head, shoulders and (before a call) where a hand should show
  const gx = px + pw / 2, sy = py + ph * 0.56, bottom = py + ph + 4;
  const guide = new Path2D();
  guide.ellipse(gx, sy - 0.66 * t, 0.29 * t, 0.36 * t, 0, 0, Math.PI * 2);
  guide.moveTo(gx - 0.62 * t, bottom); guide.lineTo(gx - 0.62 * t, sy + 0.22 * t);
  guide.quadraticCurveTo(gx - 0.62 * t, sy - 0.1 * t, gx - 0.26 * t, sy - 0.12 * t);
  guide.lineTo(gx + 0.26 * t, sy - 0.12 * t);
  guide.quadraticCurveTo(gx + 0.62 * t, sy - 0.1 * t, gx + 0.62 * t, sy + 0.22 * t); guide.lineTo(gx + 0.62 * t, bottom);
  const handSeen = tracker.has && (!!tracker.pose.v[15] || !!tracker.pose.v[16]);
  if (!mini && !handSeen) for (const d of [-1, 1]) { const hx = gx + d * 1.12 * t; guide.moveTo(hx + 0.2 * t, sy - 0.5 * t); guide.arc(hx, sy - 0.5 * t, 0.2 * t, 0, Math.PI * 2); }
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  ctx.strokeStyle = 'rgba(14,11,31,0.55)'; ctx.lineWidth = 6 * k; ctx.stroke(guide);
  ctx.strokeStyle = ok ? OK_COLOR : tooClose ? NET_COLOR : 'rgba(244,241,255,0.85)'; ctx.lineWidth = 2.5 * k;
  ctx.setLineDash([10 * k, 9 * k]); ctx.lineDashOffset = RM || tier === 2 || ok ? 0 : -now / 60; ctx.stroke(guide); ctx.setLineDash([]);
  ctx.font = `600 ${mini ? 9 : 11}px ${MONO_FONT}`; ctx.textBaseline = 'top'; ctx.textAlign = 'left'; ctx.fillStyle = 'rgba(244,241,255,0.8)';
  ctx.fillText('ONLY YOU SEE THIS', px + (mini ? 9 : 16), py + (mini ? 8 : 14));
  if (tracker.has && u > 0) {
    if (mini) drawFigure(ctx, tracker.pose, ax, ay, u, true, 'me', 1, 2, myStyle);
    else fig(tracker.pose, ax, ay, u, true, 'me', 1, myStyle, myGear(), now);
  }
  ctx.restore();
  ctx.strokeStyle = ok ? OK_COLOR : tooClose ? NET_COLOR : 'rgba(244,241,255,0.25)'; ctx.lineWidth = 1.5;
  ctx.beginPath(); ctx.roundRect(px, py, pw, ph, r); ctx.stroke();
  return { ax, ay, u, tooClose };
}
/** In a call: show the camera check when you ask for it, or by itself once you have drifted out of frame. */
let camCheck = false, badSince = 0, badSaid = false;
function drawCallCamCheck(now: number, frozen: boolean) {
  const aspect = tracker.aspect || (camCheck ? 4 / 3 : 0);
  if (!aspect) return;
  const f = tracker.frame, off = !tracker.has;
  const bad = off || f.cut || f.sw > Math.min(0.37, 0.5 * aspect) * 1.45;
  if (bad) badSince ||= now; else { badSince = 0; badSaid = false; }
  const auto = badSince > 0 && now - badSince > 1200;
  if (!camCheck && !auto) return;
  let pw: number, ph: number, px: number, py: number;
  if (off && !frozen) {
    // nobody to draw: the check takes the place of your figure
    pw = Math.max(120, Math.min(3.6 * L.u, L.cx - L.ins.left - 16)); ph = pw / aspect;
    px = Math.max(L.ins.left + 4, L.meX - pw / 2); py = L.y + 1.1 * L.u - ph / 2;
  } else {
    ph = Math.max(96, Math.min(170, H * 0.2)); pw = ph * aspect;
    px = L.ins.left + 4; py = L.ins.top + 4;
  }
  const g = drawCamGuide(px, py, pw, ph, aspect, now, true, !bad);
  const msg = g.tooClose ? 'Too close: move back' : off ? 'Step back into the outline' : 'Camera check';
  ctx.save();
  ctx.font = `700 12px ${MONO_FONT}`; ctx.textAlign = 'center'; ctx.textBaseline = 'top';
  const tw = ctx.measureText(msg).width + 20, tx = px + pw / 2, ty = py + ph + 6;
  ctx.fillStyle = 'rgba(14,11,31,0.9)'; ctx.beginPath(); ctx.roundRect(tx - tw / 2, ty, tw, 24, 12); ctx.fill();
  ctx.fillStyle = bad ? '#FF9CCB' : OK_COLOR; ctx.fillText(msg, tx, ty + 6);
  ctx.restore();
  if (auto && !badSaid) { badSaid = true; announce(g.tooClose ? 'You are too close to the camera. Move back.' : 'You are out of frame. Step back into view.'); }
}
/** Our hand touching the balloon on our side: fly it now and tell the server, which checks it. */
function tryHit(bp: BallState, now: number) {
  const p = tracker.pose;
  for (const i of [15, 16, 0]) { // both hands, and a header
    if (!p.v[i]) continue;
    const hx = -BALL.home - p.x[i], hy = p.y[i];
    if (Math.hypot(hx - bp.x, hy - bp.y) > (i ? BALL.reach : BALL.reach + 0.15)) continue;
    const r3 = (n: number) => Math.round(n * 1000) / 1000;
    const x = r3(bp.x), y = r3(bp.y);
    const spread = Math.min(1.3, 0.25 + 0.08 * rally); // aim drifts more as the rally grows
    const tx = Math.max(0.9, Math.min(3.4, BALL.home + (Math.random() - 0.5) * 2 * spread));
    ball = { s: launch(x, y, tx), t0: now };
    myHitAt = ballHitAt = now;
    pendingHit = 1 + Math.floor(Math.random() * 1e9);
    send({ t: 'hit', x, y, tx, h: pendingHit });
    navigator.vibrate?.(15);
    return;
  }
}
/** A figure with its style, hand trail and hat. */
const trails: Record<string, TrailPt[]> = { me15: [], me16: [], them15: [], them16: [] };
function fig(p: Pose, ax: number, ay: number, u: number, mirror: boolean, who: 'me' | 'them', alpha: number, style: number, gear: number, now: number) {
  const { hat, trail } = unpackGear(gear);
  if (trail && tier < 2 && !RM) {
    for (const i of [15, 16]) {
      const buf = trails[who + i];
      if (p.v[i]) { const [x, y] = screenPt(p, i, ax, ay, u, mirror); buf.push({ x, y, t: now }); }
      while (buf.length && now - buf[0].t > TRAIL_MS) buf.shift();
      drawTrail(ctx, buf, trail, who, now, u);
    }
  }
  drawFigure(ctx, p, ax, ay, u, mirror, who, alpha, tier, style);
  drawHat(ctx, p, ax, ay, u, mirror, who, hat, alpha);
}
let attractGlowUntil = 0;
function attractGlow(now: number) { if (now - attractBurstAt < 250) attractGlowUntil = now; return now - attractGlowUntil < 250 ? 1 : 0; }

let checkState = '';
function updateChecks() {
  const v = tracker.pose.v, has = tracker.has;
  const sh = has && !!v[11] && !!v[12], hand = has && (!!v[15] || !!v[16]), still = tracker.inFrame && readySince > 0;
  const key = `${+sh}${+hand}${+still}`;
  if (key === checkState) return;
  checkState = key;
  $('chkShoulders').classList.toggle('met', sh);
  $('chkHand').classList.toggle('met', hand);
  $('chkStill').classList.toggle('met', still);
}
function writeMirror(v: number, now: number) {
  const pct = v < 0 ? -1 : Math.round(v * 100);
  if (pct === lastMirrorPct || (pct >= 0 && lastMirrorPct >= 0 && now - lastMirrorWrite < 100)) return;
  lastMirrorPct = pct; lastMirrorWrite = now;
  text('mirrorPct', pct < 0 ? '–' : `${pct}%`);
  $('mirrorBar').style.transform = `scaleX(${pct < 0 ? 0 : pct / 100})`;
  const hot = pct >= 90;
  $('mirror').classList.toggle('hot', hot);
  text('mirrorLabel', hot ? 'Perfect' : 'Mirror');
}

// ---------- page lifecycle ----------
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) { lastFrameT = performance.now(); if (state !== 'landing' && state !== 'error' && !tracker.fake && !tracker.cameraLive && state !== 'loading') tracker.onLost?.(); }
});
window.addEventListener('pagehide', () => { tracker.stop(); });

// ---------- how-to carousel ----------
(function carousel() {
  const track = $('track'), slides = [...track.children] as HTMLElement[], dots = $('dots');
  const prev = $<HTMLButtonElement>('carPrev'), next = $<HTMLButtonElement>('carNext');
  let active = -1;
  const btns = slides.map((_, i) => {
    const b = document.createElement('button');
    b.type = 'button'; b.setAttribute('aria-label', `Step ${i + 1}`);
    b.onclick = () => go(i);
    dots.appendChild(b);
    return b;
  });
  function go(i: number) {
    const s = slides[Math.max(0, Math.min(slides.length - 1, i))];
    track.scrollTo({ left: s.offsetLeft - track.offsetLeft - 2, behavior: RM ? 'auto' : 'smooth' });
  }
  function update() {
    const x = track.scrollLeft;
    let best = 0, bd = Infinity;
    slides.forEach((s, i) => { const d = Math.abs(s.offsetLeft - track.offsetLeft - 2 - x); if (d < bd) { bd = d; best = i; } });
    if (x > 4 && x + track.clientWidth >= track.scrollWidth - 4) best = slides.length - 1;
    if (best === active) return;
    active = best;
    slides.forEach((s, i) => s.classList.toggle('active', i === best));
    btns.forEach((b, i) => b.setAttribute('aria-current', String(i === best)));
    prev.disabled = best === 0; next.disabled = best === slides.length - 1;
  }
  prev.onclick = () => go(active - 1);
  next.onclick = () => go(active + 1);
  track.addEventListener('scroll', () => requestAnimationFrame(update), { passive: true });
  track.addEventListener('keydown', (e) => { if (e.key === 'ArrowRight') { e.preventDefault(); go(active + 1); } if (e.key === 'ArrowLeft') { e.preventDefault(); go(active - 1); } });
  track.tabIndex = 0;
  track.setAttribute('aria-label', 'Steps, use arrow keys to move');
  window.addEventListener('resize', () => { active = -1; update(); });
  update();
})();

// ---------- PWA ----------
type BIPEvent = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> };
let installEvt: BIPEvent | null = null;
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvt = e as BIPEvent; show('install', true); });
window.addEventListener('appinstalled', () => { installEvt = null; show('install', false); toast('Installed. Find Stick Call on your home screen.'); });
$('install').onclick = async () => { if (!installEvt) return; await installEvt.prompt(); await installEvt.userChoice.catch(() => null); installEvt = null; show('install', false); };
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => { navigator.serviceWorker.register('/sw.js').catch(() => {}); });
}

// ---------- boot ----------
resize();
setState('landing');
lastFrameT = performance.now();
requestAnimationFrame(frame);
