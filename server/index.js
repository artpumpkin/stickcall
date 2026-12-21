// Stick Call server: static files + WebSocket relay on one port.
// Strangers exchange only 140-byte pose frames and a fixed set of control messages.
import http from 'node:http';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, readFileSync, statSync, writeFileSync, appendFileSync, renameSync } from 'node:fs';
import { extname, join, resolve, relative, isAbsolute, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { FRAME_BYTES, FRAME_TYPE } from './pose.js';
import { makeBot, botFrame, inReach } from './bot.js';
import { BALL, ballAt, floorTime, launch, serveState, timeToY } from './ball.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = +(process.env.PORT || 8787);
const HOST = process.env.HOST || '127.0.0.1';
const DIST = resolve(process.env.DIST || join(ROOT, 'dist'));
const DATA = process.env.DATA_DIR || join(ROOT, 'data');
const SALT = process.env.IP_SALT || randomBytes(16).toString('hex');
const TRUST_PROXY = process.env.TRUST_PROXY === '1';
const ALLOWED_ORIGINS = new Set((process.env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean));

const SESSION_MS = 60_000;
const MAX_SESSION_MS = 5 * 60_000;
const PROMPT_MS = 15_000;
const DEMO_AFTER_MS = 8_000;
const UPGRADE_AFTER_MS = 5_000; // a demo session this old gives way to a real stranger
const HF_WINDOW_MS = 600;
const HF_GLOBAL_PER_HOUR = 60;   // per IP hash: caps how far one person can move the public counters
const MAX_CONNS_PER_IP = 6;
const PROMPT_COUNT = 8; // keep in sync with src/prompts.ts
const TEAM_PROMPTS = new Set([1, 2, 6]); // scored together; keep in sync with src/prompts.ts
const RESULT_WAIT_MS = 2500; // a round's result goes out without a score that has not arrived by then
const EMOJI_COUNT = 6;
const HOUR = 3_600_000, DAY = 24 * HOUR;
const FUNNEL = new Set(['camera', 'ready', 'matched', 'completed', 'clip', 'share']);
const FUNNEL_MAX = { clip: 5, share: 5 }; // others: once per connection
const STYLE_COUNT = 3; // keep in step with FIG_STYLES in src/render.ts
const HAT_COUNT = 7, TRAIL_COUNT = 4; // keep in step with HATS and TRAILS in src/gear.ts
const CONTROL = new Set(['find', 'cancel', 'skip', 'leave', 'stay', 'hf', 'report', 'hit', 'score']);
const SERVE_MS = 1600;      // pause before a serve, after the VS intro or a drop
const BOT_MISS = 0.1;       // the demo partner misses this often (plus 1% per pass)

mkdirSync(DATA, { recursive: true });
const STATS_FILE = join(DATA, 'stats.json');
const REPORTS_FILE = join(DATA, 'reports.log');
const writeAtomic = (file, body) => { writeFileSync(file + '.tmp', body); renameSync(file + '.tmp', file); };
const stats = loadStats();
function loadStats() {
  try { return { hf: 0, sessions: 0, byCountry: {}, funnel: {}, ...JSON.parse(readFileSync(STATS_FILE, 'utf8')) }; }
  catch { return { hf: 0, sessions: 0, byCountry: {}, funnel: {} }; }
}
// today's board, per country, reset at midnight UTC: high-fives and the longest balloon rally
function today() {
  const day = new Date().toISOString().slice(0, 10);
  if (stats.today?.day !== day) stats.today = { day, hf: {}, rally: {}, best: null };
  return stats.today;
}
function board(n = 10) {
  const t = today(), cs = new Set([...Object.keys(t.hf), ...Object.keys(t.rally)]);
  return [...cs].map((c) => ({ c, hf: t.hf[c] || 0, rally: t.rally[c] || 0 }))
    .sort((a, b) => b.hf - a.hf || b.rally - a.rally).slice(0, n);
}
function saveStats() { try { writeAtomic(STATS_FILE, JSON.stringify(stats)); } catch (e) { console.error('save stats', e.message); } }
setInterval(saveStats, 60_000).unref();

// reports.log keeps 30 days; appends are synchronous, so nothing lands between the read and the rename
function pruneReports() {
  try {
    if (!existsSync(REPORTS_FILE)) return;
    const cutoff = Date.now() - 30 * DAY;
    const keep = readFileSync(REPORTS_FILE, 'utf8').split('\n').filter((l) => {
      try { return Date.parse(JSON.parse(l).at) >= cutoff; } catch { return false; }
    });
    writeAtomic(REPORTS_FILE, keep.length ? keep.join('\n') + '\n' : '');
  } catch (e) { console.error('prune reports', e.message); }
}
pruneReports();
setInterval(pruneReports, DAY).unref();

// ---------- abuse limits (in memory, keyed by hashed IP) ----------
const ipMatches = new Map();   // ipHash -> [timestamps]
const ipHf = new Map();        // ipHash -> [timestamps] of high-fives that moved the global counters
const ipReports = new Map();   // reported ipHash -> Map(reporter ipHash -> ts)
const ipConns = new Map();     // ipHash -> open sockets
const cooldown = new Map();    // ipHash -> until (ms)
const recent = (map, key, windowMs) => {
  const now = Date.now();
  const arr = (map.get(key) || []).filter((t) => now - t < windowMs);
  map.set(key, arr);
  return arr;
};
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of cooldown) if (v < now) cooldown.delete(k);
  for (const m of [ipMatches, ipHf]) for (const [k, v] of m) if (!v.some((t) => now - t < HOUR)) m.delete(k);
  for (const [k, by] of ipReports) {
    for (const [r, t] of by) if (now - t >= HOUR) by.delete(r);
    if (!by.size) ipReports.delete(k);
  }
}, 600_000).unref();

// ---------- proxy trust ----------
// Caddy reaches the container from loopback or a private Docker network; anything else is a direct
// client whose CF / X-Forwarded-* headers are not to be believed.
const PRIVATE = /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|::1$|f[cd][0-9a-f]{2}:)/i;
function fromProxy(req) {
  if (TRUST_PROXY) return true;
  return PRIVATE.test(String(req.socket.remoteAddress || '').replace(/^::ffff:/, ''));
}
function clientIp(req) {
  const sock = String(req.socket.remoteAddress || '');
  if (!fromProxy(req)) return sock;
  return String(req.headers['cf-connecting-ip'] || String(req.headers['x-forwarded-for'] || '').split(',')[0] || sock).trim();
}
function countryOf(req) {
  if (!fromProxy(req)) return null;
  const c = String(req.headers['cf-ipcountry'] || '').toUpperCase();
  return /^[A-Z]{2}$/.test(c) && c !== 'XX' && c !== 'T1' ? c : null;
}
const viaHttps = (req) => fromProxy(req) && String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';
const originOk = (o) => !o || ALLOWED_ORIGINS.has(o) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(o);

// ---------- static files ----------
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.avif': 'image/avif', '.ico': 'image/x-icon',
  '.wasm': 'application/wasm', '.task': 'application/octet-stream', '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8', '.webmanifest': 'application/manifest+json', '.woff': 'font/woff', '.woff2': 'font/woff2',
};
const PAGES = { '/': 'index.html', '/terms': 'terms.html', '/terms.html': 'terms.html', '/privacy': 'privacy.html', '/privacy.html': 'privacy.html' };
const NOT_FOUND_HTML = '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Not found · Stick Call</title>'
  + '<p style="font:16px system-ui;text-align:center;margin-top:20vh">Nothing here. <a href="/">Back to Stick Call</a></p>';
const SECURITY = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(self), microphone=(), geolocation=()',
  'X-Frame-Options': 'DENY',
  'Cross-Origin-Opener-Policy': 'same-origin',
};
const security = (req) => (req && viaHttps(req) ? { ...SECURITY, 'Strict-Transport-Security': 'max-age=31536000' } : SECURITY);

function sendFile(req, res, file, code, extra = {}) {
  let size; try { size = statSync(file).size; } catch { return send(res, 404, 'not found'); }
  const ext = extname(file);
  res.writeHead(code, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Content-Length': size, ...extra, ...security(req) });
  if (req.method === 'HEAD') return res.end();
  const st = createReadStream(file);
  st.on('error', () => res.destroy());
  st.pipe(res);
}
function serveStatic(req, res, path, search) { // path is decoded and checked by the caller
  if (path === '/index.html') {
    res.writeHead(301, { Location: '/' + search, 'Cache-Control': 'public, max-age=3600', ...security(req) });
    return res.end();
  }
  if (PAGES[path]) return sendFile(req, res, join(DIST, PAGES[path]), 200, { 'Cache-Control': 'no-cache' });
  if (!extname(path)) return notFound(req, res);
  const file = resolve(DIST, '.' + path);
  const rel = relative(DIST, file);
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) return send(res, 403, 'forbidden');
  let st; try { st = statSync(file); } catch { return send(res, 404, 'not found'); }
  if (!st.isFile()) return send(res, 404, 'not found');
  let cache = 'public, max-age=3600';
  if (path.startsWith('/assets/')) cache = 'public, max-age=31536000, immutable';
  else if (path.startsWith('/models/') || path.startsWith('/mpwasm/')) cache = 'public, max-age=2592000';
  else if (path === '/sw.js' || extname(path) === '.html') cache = 'no-cache';
  const extra = { 'Cache-Control': cache };
  if (path === '/sw.js') extra['Service-Worker-Allowed'] = '/';
  sendFile(req, res, file, 200, extra);
}
function notFound(req, res) {
  const page = join(DIST, '404.html');
  if (existsSync(page)) return sendFile(req, res, page, 404, { 'Cache-Control': 'no-cache' });
  res.writeHead(404, { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-cache', ...security(req) });
  res.end(req.method === 'HEAD' ? undefined : NOT_FOUND_HTML);
}
function send(res, code, body, type = 'text/plain; charset=utf-8') {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', ...security(res.req) });
  res.end(body);
}
function topCountries(n = 5) {
  return Object.entries(stats.byCountry).sort((a, b) => b[1] - a[1]).slice(0, n).map(([c, v]) => ({ c, n: v }));
}
function keyOk(given) {
  const want = process.env.ADMIN_KEY;
  if (!want || typeof given !== 'string') return false;
  const a = Buffer.from(given), b = Buffer.from(want);
  return a.length === b.length && timingSafeEqual(a, b);
}

const server = http.createServer((req, res) => {
  try {
    let url, path;
    try {
      url = new URL(req.url || '/', 'http://x');
      path = decodeURIComponent(url.pathname);
      if (path.includes('\0')) throw new Error('nul');
    } catch { return send(res, 400, 'bad request'); }
    if (path === '/healthz') return send(res, 200, 'ok');
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'method not allowed');
    if (path === '/api/stats') {
      if (req.method === 'GET' && url.searchParams.get('visit') === '1') stats.funnel.visit = (stats.funnel.visit || 0) + 1;
      return send(res, 200, JSON.stringify({ online: clients.size, hf: stats.hf, top: topCountries(), sessions: stats.sessions, board: board(), best: today().best, you: countryOf(req) }), 'application/json');
    }
    if (path === '/api/funnel') {
      if (!keyOk(url.searchParams.get('key'))) return notFound(req, res);
      return send(res, 200, JSON.stringify({ funnel: stats.funnel, hf: stats.hf, sessions: stats.sessions, online: clients.size, waiting: queue.length }), 'application/json');
    }
    serveStatic(req, res, path, url.search);
  } catch (e) {
    console.error('request', req.url, e);
    if (!res.headersSent) send(res, 500, 'server error'); else res.destroy();
  }
});

// ---------- realtime ----------
const wss = new WebSocketServer({ noServer: true, perMessageDeflate: false, maxPayload: 1024 });
const clients = new Set();
let queue = [];
let nextId = 1;

server.on('upgrade', (req, socket, head) => {
  socket.on('error', () => {});
  if (!req.url?.startsWith('/ws')) return socket.destroy();
  if (!originOk(req.headers.origin)) { socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'); return; }
  wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
});

const json = (ws, msg) => { if (ws && !ws.isBot && ws.readyState === 1) ws.send(JSON.stringify(msg)); };

wss.on('connection', (ws, req) => {
  ws.on('error', () => {});
  ws.ip = createHash('sha256').update(SALT + clientIp(req)).digest('hex').slice(0, 16);
  const conns = ipConns.get(ws.ip) || 0;
  if (conns >= MAX_CONNS_PER_IP) return ws.close(1008, 'too many connections');
  ipConns.set(ws.ip, conns + 1);
  ws.id = nextId++;
  ws.country = countryOf(req);
  ws.alive = true;
  ws.session = null;
  ws.ev = new Map();
  const now0 = Date.now();
  ws.tokens = 25; ws.tokenAt = now0;          // pose frames
  ws.ctlTokens = 20; ws.ctlAt = now0;         // find/skip/leave/stay/hf/report/cancel
  ws.msgTokens = 8; ws.msgAt = now0;          // emoji/ev and anything unknown
  clients.add(ws);
  json(ws, { t: 'hello', online: clients.size, hf: stats.hf, country: ws.country });

  ws.on('pong', () => { ws.alive = true; });
  ws.on('message', (data, isBinary) => {
    const now = Date.now();
    if (isBinary) {
      ws.tokens = Math.min(25, ws.tokens + (now - ws.tokenAt) / 1000 * 20); ws.tokenAt = now;
      if (data.length !== FRAME_BYTES || data[0] !== FRAME_TYPE) return; // nothing but pose frames
      if (ws.tokens < 1) return; ws.tokens -= 1;
      const p = partnerOf(ws);
      if (p && !p.isBot && p.readyState === 1 && p.bufferedAmount < 64 * 1024) p.send(data, { binary: true });
      return;
    }
    if (data.length > 200) return;
    let m; try { m = JSON.parse(data.toString()); } catch { m = null; }
    if (!m || typeof m !== 'object') m = { t: null };
    // separate buckets so a burst of emoji can never starve skip/leave/hf
    if (CONTROL.has(m.t)) {
      ws.ctlTokens = Math.min(20, ws.ctlTokens + (now - ws.ctlAt) / 1000 * 5); ws.ctlAt = now;
      if (ws.ctlTokens < 1) return; ws.ctlTokens -= 1;
    } else {
      ws.msgTokens = Math.min(8, ws.msgTokens + (now - ws.msgAt) / 1000 * 3); ws.msgAt = now;
      if (ws.msgTokens < 1) return; ws.msgTokens -= 1;
    }
    handle(ws, m);
  });
  ws.on('close', () => {
    clients.delete(ws);
    const n = (ipConns.get(ws.ip) || 1) - 1;
    if (n > 0) ipConns.set(ws.ip, n); else ipConns.delete(ws.ip);
    dequeue(ws);
    if (ws.session) endSession(ws.session, 'partner_left', ws);
  });
});

const heartbeat = setInterval(() => {
  for (const ws of clients) {
    if (!ws.alive) { ws.terminate(); continue; }
    ws.alive = false; ws.ping();
  }
}, 25_000);
heartbeat.unref();
setInterval(() => {
  const msg = { t: 'stats', online: clients.size, hf: stats.hf };
  for (const ws of clients) if (!ws.session) json(ws, msg);
}, 10_000).unref();

function partnerOf(ws) {
  const s = ws.session; if (!s) return null;
  return s.a === ws ? s.b : s.a;
}

function handle(ws, m) {
  switch (m.t) {
    case 'find': return find(ws);
    case 'cancel': // a 'matched' may already be in flight: cancelling also ends that session
    case 'leave':
      dequeue(ws);
      if (ws.session) endSession(ws.session, 'skip', ws);
      return;
    case 'skip':
      if (ws.session) endSession(ws.session, 'skip', ws);
      return find(ws);
    case 'stay': return stay(ws);
    case 'emoji': {
      const e = m.e | 0; if (e < 0 || e >= EMOJI_COUNT) return;
      return json(partnerOf(ws), { t: 'emoji', e });
    }
    case 'style': { // figure look: 0 neon, 1 sticker, 2 pixel. Kept for the connection, shown to the partner.
      const s = m.s | 0; if (s < 0 || s >= STYLE_COUNT) return;
      ws.style = s;
      return json(partnerOf(ws), { t: 'style', s });
    }
    case 'gear': { // hat | trail << 3, earned in the player's own passport (cosmetic, not checked here)
      const g = m.g;
      if (!Number.isInteger(g) || g < 0 || (g & 7) >= HAT_COUNT || (g >> 3) >= TRAIL_COUNT) return;
      ws.gear = g;
      return json(partnerOf(ws), { t: 'gear', g });
    }
    case 'hf': return highFive(ws);
    case 'hit': return hit(ws, m);
    case 'score': return score(ws, m);
    case 'report': return report(ws);
    case 'ev': {
      if (!FUNNEL.has(m.n)) return;
      const n = ws.ev.get(m.n) || 0;
      if (n >= (FUNNEL_MAX[m.n] || 1)) return;
      ws.ev.set(m.n, n + 1);
      stats.funnel[m.n] = (stats.funnel[m.n] || 0) + 1;
      return;
    }
  }
}

function find(ws) {
  if (ws.session || queue.includes(ws)) return;
  const until = cooldown.get(ws.ip);
  if (until && until > Date.now()) return json(ws, { t: 'error', code: 'cooldown', until });
  const m = recent(ipMatches, ws.ip, 60_000);
  if (m.length >= 8) return json(ws, { t: 'error', code: 'rate' });
  queue.push(ws);
  json(ws, { t: 'waiting', online: clients.size });
  clearTimeout(ws.demoTimer);
  ws.demoTimer = setTimeout(() => {
    if (!queue.includes(ws) || ws.readyState !== 1) return;
    if (!upgrade(ws)) { dequeue(ws); startSession(ws, makeBot()); }
  }, DEMO_AFTER_MS);
  tryMatch();
  if (queue.includes(ws)) upgrade(ws);
}
// Nobody is waiting, but someone may be passing time with the demo partner: pair them with ws instead.
function upgrade(ws) {
  const now = Date.now();
  const score = (c) => c.session.startedAt + (c.id === ws.lastPartner ? DAY : 0); // longest demo first, last partner last
  let best = null;
  for (const c of clients) {
    const s = c.session;
    if (c === ws || !s || s.ended || !s.b.isBot || c.readyState !== 1 || now - s.startedAt < UPGRADE_AFTER_MS) continue;
    if (!best || score(c) < score(best)) best = c;
  }
  if (!best) return false;
  dequeue(ws);
  endSession(best.session, 'upgrade');
  startSession(ws, best);
  return true;
}
function dequeue(ws) {
  clearTimeout(ws.demoTimer);
  queue = queue.filter((c) => c !== ws);
}
function tryMatch() {
  queue = queue.filter((c) => c.readyState === 1);
  while (queue.length >= 2) {
    const a = queue.shift();
    // prefer someone other than the last partner when there is a choice
    let idx = queue.findIndex((c) => c.id !== a.lastPartner);
    if (idx < 0) idx = 0;
    const [b] = queue.splice(idx, 1);
    clearTimeout(a.demoTimer); clearTimeout(b.demoTimer);
    startSession(a, b);
  }
}

function startSession(a, b) {
  const now = Date.now();
  const s = { a, b, startedAt: now, endsAt: now + SESSION_MS, stay: new Set(), hf: new Map(), hfCount: 0, lastHf: 0, ended: false,
    ball: null, rally: 0, bestRally: 0, lastHitter: null };
  a.session = s;
  if (!b.isBot) b.session = s;
  for (const c of [a, b]) if (!c.isBot) recent(ipMatches, c.ip, 60_000).push(now);
  if (!b.isBot) { a.lastPartner = b.id; b.lastPartner = a.id; }
  const prompt = Math.floor(Math.random() * PROMPT_COUNT);
  json(a, { t: 'matched', country: b.country, demo: !!b.isBot, endsIn: SESSION_MS, prompt, style: b.style | 0, gear: b.gear | 0 });
  json(b, { t: 'matched', country: a.country, demo: false, endsIn: SESSION_MS, prompt, style: a.style | 0, gear: a.gear | 0 });
  s.round = { i: prompt, scores: new Map(), done: false };
  s.promptTimer = setInterval(() => {
    let i = Math.floor(Math.random() * PROMPT_COUNT);
    if (i === s.round.i) i = (i + 1 + Math.floor(Math.random() * (PROMPT_COUNT - 1))) % PROMPT_COUNT; // never the same twice in a row
    clearTimeout(s.roundTimer);
    s.round = { i, scores: new Map(), done: false };
    json(a, { t: 'prompt', i }); json(b, { t: 'prompt', i });
  }, PROMPT_MS);
  s.endTimer = setTimeout(() => endSession(s, 'time'), SESSION_MS);
  s.serveTimer = setTimeout(() => serve(s, Math.random() < 0.5 ? -1 : 1), SERVE_MS);
  if (b.isBot) {
    s.botTimer = setInterval(() => {
      if (a.readyState === 1 && a.bufferedAmount < 64 * 1024) a.send(botFrame(b), { binary: true });
    }, 1000 / 15);
  }
}

function endSession(s, reason, by) {
  if (s.ended) return;
  s.ended = true;
  clearInterval(s.promptTimer); clearInterval(s.botTimer); clearTimeout(s.endTimer);
  clearTimeout(s.serveTimer); clearTimeout(s.floorTimer); clearTimeout(s.botHitTimer); clearTimeout(s.roundTimer);
  if (reason !== 'upgrade') stats.sessions++;
  for (const c of [s.a, s.b]) {
    if (c.isBot) continue;
    c.session = null;
    const r = reason === 'time' || reason === 'upgrade' ? reason : c === by ? 'you_left' : 'partner_left';
    json(c, { t: 'ended', reason: r, hf: s.hfCount, online: clients.size });
  }
}

function stay(ws) {
  const s = ws.session; const p = partnerOf(ws); if (!s || !p) return;
  if (s.endsAt - s.startedAt + SESSION_MS > MAX_SESSION_MS) {
    s.stay.clear();
    json(s.a, { t: 'error', code: 'max_length' }); json(s.b, { t: 'error', code: 'max_length' });
    return;
  }
  s.stay.add(ws);
  json(p, { t: 'stay' });
  if (!p.isBot && !s.stay.has(p)) return;
  s.stay.clear();
  s.endsAt += SESSION_MS;
  clearTimeout(s.endTimer);
  const left = s.endsAt - Date.now();
  s.endTimer = setTimeout(() => endSession(s, 'time'), left);
  json(s.a, { t: 'extended', endsIn: left }); json(s.b, { t: 'extended', endsIn: left });
}

function highFive(ws) {
  const s = ws.session; const p = partnerOf(ws); if (!s || !p) return;
  const now = Date.now();
  if (now - s.lastHf < 1200) return;
  let counted = false;
  if (p.isBot) counted = inReach((now - p.t0) / 1000, p.phase);
  else {
    s.hf.set(ws, now);
    const other = s.hf.get(p);
    counted = other !== undefined && now - other < HF_WINDOW_MS;
  }
  if (!counted) return;
  s.hf.clear();
  s.lastHf = now;
  s.hfCount++;
  // the session always counts it; the public counters only up to HF_GLOBAL_PER_HOUR per IP
  const humans = [ws, p].filter((c) => !c.isBot);
  if (humans.every((c) => recent(ipHf, c.ip, HOUR).length < HF_GLOBAL_PER_HOUR)) {
    for (const c of humans) ipHf.get(c.ip).push(now);
    stats.hf++;
    const t = today();
    for (const c of [ws, p]) if (c.country) {
      stats.byCountry[c.country] = (stats.byCountry[c.country] || 0) + 1;
      t.hf[c.country] = (t.hf[c.country] || 0) + 1;
    }
  }
  const msg = { t: 'hf', total: stats.hf, n: s.hfCount };
  json(s.a, msg); json(s.b, msg);
}

// ---------- balloon rally ----------
// The server owns the balloon. Its state is in A's frame (A on the left, x < 0); B gets x mirrored,
// since everyone sees themself on the left. A state is only sent when it changes: both browsers
// compute the same flight from it (server/ball.js). Hits are detected by the hitter's browser and
// checked here against the server's own flight.
const fin = (n, lo, hi) => typeof n === 'number' && Number.isFinite(n) && n >= lo && n <= hi;
function ballNow(s, now = Date.now()) { return s.ball ? ballAt(s.ball, (now - s.ball.t0) / 1000) : null; }
function setBall(s, st, by, h) {
  s.ball = { ...st, t0: Date.now() };
  clearTimeout(s.floorTimer); clearTimeout(s.botHitTimer);
  s.floorTimer = setTimeout(() => drop(s), floorTime(st) * 1000);
  for (const c of [s.a, s.b]) {
    if (c.isBot) continue;
    const f = c === s.b ? -1 : 1;
    json(c, { t: 'ball', x: st.x * f, y: st.y, vx: st.vx * f, vy: st.vy, by: !by ? 'serve' : by === c ? 'you' : 'them', rally: s.rally, ...(by === c && h ? { h } : {}) });
  }
  if (s.b.isBot && by !== s.b) botReturn(s);
}
function serve(s, side) {
  if (s.ended) return;
  s.rally = 0; s.lastHitter = null;
  setBall(s, serveState(side), null);
}
function drop(s) {
  if (s.ended || !s.ball) return;
  const p = ballNow(s), loser = p.x < 0 ? s.a : s.b, n = s.rally;
  s.ball = null;
  if (n > s.bestRally) s.bestRally = n;
  if (n > 0) {
    const t = today();
    for (const c of [s.a, s.b]) if (!c.isBot && c.country && n > (t.rally[c.country] || 0)) t.rally[c.country] = n;
    if (n > (t.best?.n || 0)) t.best = { n, a: s.a.country, b: s.b.country, demo: !!s.b.isBot };
  }
  for (const c of [s.a, s.b]) json(c, { t: 'drop', you: c === loser, rally: n });
  s.serveTimer = setTimeout(() => serve(s, loser === s.a ? -1 : 1), SERVE_MS);
}
/** `x, y, tx` in the hitter's own frame. */
function applyHit(s, who, x, y, tx, h) {
  const st = launch(x, y, Math.max(0.9, Math.min(3.4, tx)));
  if (who !== s.lastHitter) s.rally++;
  s.lastHitter = who;
  const f = who === s.b ? -1 : 1;
  setBall(s, { x: st.x * f, y: st.y, vx: st.vx * f, vy: st.vy }, who, h);
}
function hit(ws, m) {
  const s = ws.session; if (!s || s.ended || !s.ball) return;
  const now = Date.now();
  if (now - (ws.lastHitAt || 0) < 300) return;
  if (!fin(m.x, -BALL.wall - 0.1, BALL.side) || !fin(m.y, -6, 4) || !fin(m.tx, -5, 5)) return;
  const p = ballNow(s, now), f = ws === s.b ? -1 : 1;
  // the hitter sees the flight up to a round trip late: allow some distance
  if (Math.hypot(p.x * f - m.x, p.y - m.y) > 2.5) return;
  ws.lastHitAt = now;
  applyHit(s, ws, m.x, m.y, m.tx, typeof m.h === 'number' ? m.h | 0 : 0);
}
// The demo partner returns the balloon when it comes down on its side, and misses now and then.
function botReturn(s) {
  const t = timeToY(s.ball, 0.2); if (t === null) return;
  const p = ballAt(s.ball, t);
  if (p.x < 0.3) return; // not coming to the bot's side
  if (Math.random() < BOT_MISS + 0.01 * s.rally) return;
  s.botHitTimer = setTimeout(() => {
    if (s.ended || !s.ball) return;
    applyHit(s, s.b, -p.x, p.y, BALL.home + (Math.random() - 0.5) * 1.2);
  }, t * 1000);
}

// ---------- scored prompt rounds ----------
// Each browser scores its own player (0-100) at the freeze; the server pairs the two and sends both.
function score(ws, m) {
  const s = ws.session, r = s?.round;
  if (!r || r.done || s.ended || r.scores.has(ws)) return;
  const v = m.v;
  if ((m.i | 0) !== r.i || !Number.isInteger(v) || v < 0 || v > 100) return;
  r.scores.set(ws, v);
  const p = partnerOf(ws);
  if (p.isBot) r.scores.set(p, TEAM_PROMPTS.has(r.i) ? v : 35 + Math.floor(Math.random() * 56));
  clearTimeout(s.roundTimer);
  if (r.scores.size >= 2) roundResult(s);
  else s.roundTimer = setTimeout(() => roundResult(s), RESULT_WAIT_MS);
}
function roundResult(s) {
  const r = s.round; if (!r || r.done || s.ended) return;
  r.done = true;
  for (const c of [s.a, s.b]) {
    const o = c === s.a ? s.b : s.a;
    json(c, { t: 'result', i: r.i, you: r.scores.get(c) ?? null, them: r.scores.get(o) ?? null });
  }
}

function report(ws) {
  const s = ws.session; if (!s) return;
  const p = partnerOf(ws);
  if (p && !p.isBot) {
    // one reporter counts once, so a single person cannot get someone (and their whole NAT) banned
    const now = Date.now();
    const by = ipReports.get(p.ip) || new Map();
    ipReports.set(p.ip, by);
    for (const [r, t] of by) if (now - t >= HOUR) by.delete(r);
    if (ws.ip !== p.ip) by.set(ws.ip, now);
    if (by.size >= 3) cooldown.set(p.ip, now + DAY);
    try { appendFileSync(REPORTS_FILE, JSON.stringify({ at: new Date().toISOString(), reported: p.ip, by: ws.ip }) + '\n'); } catch {}
  }
  endSession(s, 'skip', ws);
  json(ws, { t: 'reported' });
}

function shutdown() {
  saveStats();
  for (const ws of clients) ws.close(1001, 'restarting');
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
// last line of defence: one bad request or message must not drop every live call
process.on('uncaughtException', (e) => { console.error('uncaught', e); saveStats(); });

server.listen(PORT, HOST, () => console.log(`stickcall listening on ${HOST}:${PORT}`));
