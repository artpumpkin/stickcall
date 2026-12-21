// End-to-end smoke test against a running server: HTTP routing and hardening, two humans pair,
// relay frames, high-five, skip, reports, a lone client gets a demo partner, a real stranger replaces it.
// Set ADMIN_KEY to the server's key to also check the funnel counters.
import http from 'node:http';
import WebSocket from 'ws';
const URL = process.env.URL || 'ws://127.0.0.1:8787/ws';
const HTTP = URL.replace(/^ws/, 'http').replace(/\/ws$/, '');
const RUN = Math.floor(Math.random() * 250); // fresh fake IPs per run, so cooldowns from a previous run do not interfere
const frame = () => { const b = Buffer.alloc(140, 0x80); b[0] = 1; return b; };
const open = (name, { country = name === 'A' ? 'MA' : 'FR', ip = `10.${RUN}.0.${name.charCodeAt(0)}`, origin } = {}) => new Promise((res, rej) => {
  const headers = { 'cf-ipcountry': country, 'cf-connecting-ip': ip };
  const ws = new WebSocket(URL, { headers, ...(origin ? { origin } : {}) });
  ws.msgs = []; ws.frames = 0;
  ws.on('message', (d, bin) => { if (bin) ws.frames++; else ws.msgs.push(JSON.parse(d)); });
  ws.on('open', () => res(ws));
  ws.on('unexpected-response', (_, r) => rej(new Error('HTTP ' + r.statusCode)));
  ws.on('error', () => {});
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const last = (ws, t) => ws.msgs.filter((m) => m.t === t).at(-1);
const ok = (c, msg) => { console.log(c ? 'PASS' : 'FAIL', msg); if (!c) process.exitCode = 1; };
const send = (ws, m) => ws.send(JSON.stringify(m));
// raw request: fetch() would normalise the malformed paths we want to send
const get = (path) => new Promise((res) => {
  http.get(HTTP + '/', { path }, (r) => { r.resume(); r.on('end', () => res(r)); }).on('error', (e) => res({ statusCode: 0, headers: {}, e }));
});
const funnel = async () => process.env.ADMIN_KEY
  ? (await (await fetch(`${HTTP}/api/funnel?key=${encodeURIComponent(process.env.ADMIN_KEY)}`)).json()).funnel : null;

// ---------- HTTP ----------
ok((await get('/%E0%A4%A')).statusCode === 400, 'malformed percent-encoding returns 400');
ok((await get('//a:b')).statusCode === 400, 'malformed request target returns 400');
ok((await get('/healthz')).statusCode === 200, 'server survives malformed URLs');
const nope = await get('/nope');
ok(nope.statusCode === 404 && /text\/html/.test(nope.headers['content-type']), '/nope is an HTML 404');
ok((await get('/terms')).statusCode === 200 && (await get('/privacy.html')).statusCode === 200, '/terms and /privacy.html are 200');
const home = await get('/?selftest');
ok(home.statusCode === 200 && home.headers['cache-control'] === 'no-cache', '/?selftest serves index.html, no-cache');
ok(home.headers['cross-origin-opener-policy'] === 'same-origin' && !home.headers['strict-transport-security'], 'COOP set, no HSTS over plain http');
const idx = await get('/index.html?x=1');
ok(idx.statusCode === 301 && idx.headers.location === '/?x=1', '/index.html redirects to / with the query');
ok((await get('/..%2fdist-old%2findex.html')).statusCode === 403, 'path traversal refused');
ok((await get('/api/funnel?key=wrong')).statusCode === 404, 'wrong admin key is a 404');
const model = await get('/models/pose_landmarker_lite.task');
ok(model.statusCode !== 200 || model.headers['cache-control'] === 'public, max-age=2592000', 'models cached for 30 days');
const sw = await get('/sw.js');
ok(sw.statusCode !== 200 || (sw.headers['cache-control'] === 'no-cache' && sw.headers['service-worker-allowed'] === '/'), `sw.js headers (status ${sw.statusCode})`);
if (process.env.ADMIN_KEY) {
  const v0 = (await funnel()).visit || 0;
  await fetch(`${HTTP}/api/stats`); await fetch(`${HTTP}/api/stats?visit=1`);
  ok(((await funnel()).visit || 0) === v0 + 1, 'only ?visit=1 counts a visit');
}

// ---------- WebSocket admission ----------
await open('O', { origin: 'https://evil.example' }).then((w) => { w.close(); ok(false, 'foreign Origin rejected'); }, (e) => ok(/403/.test(e.message), 'foreign Origin rejected'));
await open('L', { origin: 'http://localhost:5173' }).then((w) => { w.close(); ok(true, 'localhost Origin allowed'); }, () => ok(false, 'localhost Origin allowed'));
{
  const socks = [];
  for (let i = 0; i < 7; i++) socks.push(await open('C', { ip: `10.${RUN}.9.9` }));
  const code = await new Promise((r) => { socks[6].on('close', (c) => r(c)); setTimeout(() => r(0), 1000); });
  ok(code === 1008, `7th socket from one IP closed with 1008 (${code})`);
  socks.forEach((w) => w.close());
}

// ---------- reports ----------
{
  const v = await open('V'), rs = [await open('1'), await open('2'), await open('3')];
  await sleep(100);
  const round = async (r) => {
    send(v, { t: 'find' }); send(r, { t: 'find' }); await sleep(150);
    const matched = r.msgs.at(-1)?.t === 'matched';
    send(r, { t: 'report' }); await sleep(150);
    return matched;
  };
  let all = true;
  for (let i = 0; i < 3; i++) all = (await round(rs[0])) && all;
  send(v, { t: 'find' }); await sleep(100);
  ok(all && last(v, 'waiting') && last(v, 'error')?.code !== 'cooldown', 'one reporter reporting 3 times does not ban');
  send(v, { t: 'cancel' }); await sleep(100);
  all = (await round(rs[1])) && (await round(rs[2]));
  send(v, { t: 'find' }); await sleep(100);
  ok(all && last(v, 'error')?.code === 'cooldown', '3 distinct reporters trigger the cooldown');
  [v, ...rs].forEach((w) => w.close());
  await sleep(100);
}

// ---------- two humans ----------
const a = await open('A'), b = await open('B');
await sleep(200);
ok(last(a, 'hello')?.country === 'MA', 'hello carries country');
send(a, { t: 'style', s: 2 }); send(b, { t: 'style', s: 99 });
send(a, { t: 'find' }); send(b, { t: 'find' });
await sleep(300);
ok(last(b, 'matched')?.style === 2 && last(a, 'matched')?.style === 0, 'matched carries the partner figure style; invalid style ignored');
ok(last(a, 'matched')?.country === 'FR' && last(b, 'matched')?.country === 'MA', 'two humans matched with flags');
ok(last(a, 'matched')?.demo === false, 'not a demo');
for (let i = 0; i < 10; i++) { a.send(frame()); await sleep(70); }
a.send(Buffer.alloc(100)); a.send(Buffer.from('hello text as binary...'));
await sleep(200);
ok(b.frames === 10, `valid frames relayed, invalid dropped (${b.frames}/10)`);
send(a, { t: 'emoji', e: 2 }); await sleep(100);
ok(last(b, 'emoji')?.e === 2, 'emoji forwarded');
{
  const i = last(a, 'matched').prompt;
  send(a, { t: 'score', i, v: 101 }); send(a, { t: 'score', i: (i + 1) % 8, v: 50 }); await sleep(100);
  ok(!last(a, 'result'), 'out-of-range score and wrong round are ignored');
  send(a, { t: 'score', i, v: 80 }); send(b, { t: 'score', i, v: 40 }); await sleep(150);
  ok(last(a, 'result')?.you === 80 && last(a, 'result')?.them === 40 && last(b, 'result')?.you === 40, 'round result pairs both scores');
}
send(b, { t: 'gear', g: 7 }); send(b, { t: 'gear', g: 2 | (3 << 3) }); await sleep(100);
ok(a.msgs.filter((m) => m.t === 'gear').length === 1 && last(a, 'gear')?.g === 26, 'gear forwarded; an unknown hat is ignored');
send(b, { t: 'style', s: 1 }); await sleep(100);
ok(last(a, 'style')?.s === 1, 'style change forwarded mid-call');
// balloon rally: served after 1.6 s, hits checked against the server's flight, drop ends the rally
await sleep(1500);
{
  const { ballAt } = await import('../server/ball.js');
  const sa = last(a, 'ball'), sb = last(b, 'ball');
  ok(sa?.by === 'serve' && sb?.by === 'serve' && sa.x === -sb.x, 'balloon served to both, mirrored for B');
  const who = sa.x < 0 ? a : b, other = who === a ? b : a, mine = last(who, 'ball');
  const p = ballAt(mine, 0.3);
  send(who, { t: 'hit', x: p.x + 5, y: p.y, tx: 1.95, h: 7 }); await sleep(100);
  ok(last(who, 'ball') === mine, 'a hit far from the balloon is ignored');
  send(who, { t: 'hit', x: Math.round(p.x * 1000) / 1000, y: Math.round(p.y * 1000) / 1000, tx: 1.95, h: 7 }); await sleep(150);
  const h1 = last(who, 'ball'), h2 = last(other, 'ball');
  ok(h1?.by === 'you' && h1.h === 7 && h1.rally === 1 && h2?.by === 'them' && h2.h === undefined && h2.x === -h1.x, 'hit relayed with rally 1; only the hitter gets its id back');
  send(who, { t: 'hit', x: 3, y: 0, tx: 1.95 }); await sleep(100);
  ok(last(other, 'ball') === h2, 'a hit from past your own side is ignored');
  console.log('waiting for the balloon to land…');
  for (let i = 0; i < 60 && !last(a, 'drop'); i++) await sleep(100);
  ok(last(a, 'drop')?.rally === 1 && last(b, 'drop')?.rally === 1 && last(a, 'drop').you !== last(b, 'drop').you, 'balloon drop ends the rally; one side missed');
}
send(a, { t: 'hf' }); await sleep(100); send(b, { t: 'hf' }); await sleep(150);
ok(last(a, 'hf')?.n === 1 && last(b, 'hf')?.n === 1, 'high-five counted when both report within 600 ms');
send(a, { t: 'hf' }); await sleep(900); send(b, { t: 'hf' }); await sleep(150);
ok(a.msgs.filter((m) => m.t === 'hf').length === 1, 'reports 900 ms apart do not count');
send(a, { t: 'stay' }); await sleep(100);
ok(!!last(b, 'stay'), 'partner told about stay');
send(b, { t: 'stay' }); await sleep(100);
ok(!!last(a, 'extended'), 'both stay extends the call');
if (process.env.ADMIN_KEY) {
  const c0 = (await funnel()).camera || 0;
  for (let i = 0; i < 3; i++) send(a, { t: 'ev', n: 'camera' });
  await sleep(100);
  ok(((await funnel()).camera || 0) === c0 + 1, 'funnel event counted once per connection');
}
const e0 = b.msgs.filter((m) => m.t === 'emoji').length;
for (let i = 0; i < 30; i++) send(a, { t: 'emoji', e: 1 });
send(a, { t: 'skip' }); await sleep(200);
ok(b.msgs.filter((m) => m.t === 'emoji').length - e0 < 30, 'emoji spam is rate limited');
ok(last(b, 'ended')?.reason === 'partner_left', 'skip right after emoji spam still ends the call');
ok(last(a, 'waiting') !== undefined, 'skipper is back in the queue');
b.close();

// ---------- demo partner, then a real stranger ----------
console.log('waiting 9 s for the demo partner…');
await sleep(9000);
ok(last(a, 'matched')?.demo === true, 'lone client gets a demo partner after 8 s');
const f0 = a.frames; await sleep(1000);
ok(a.frames - f0 >= 12, `demo partner streams frames (${a.frames - f0}/s)`);
await sleep(4200);
const before = (await (await fetch(`${HTTP}/api/stats`)).json()).sessions;
const c = await open('C');
send(c, { t: 'find' }); await sleep(300);
ok(last(a, 'ended')?.reason === 'upgrade', 'demo session ends with reason upgrade when a real stranger arrives');
ok(last(a, 'matched')?.demo === false && last(c, 'matched')?.demo === false, 'demo user and newcomer are matched');
ok((await (await fetch(`${HTTP}/api/stats`)).json()).sessions === before, 'upgraded demo session is not counted as completed');
a.close(); c.close();
const s = await (await fetch(`${HTTP}/api/stats`)).json();
ok(s.hf >= 1 && s.top.some((x) => x.c === 'MA'), `stats: ${JSON.stringify(s)}`);
const ma = s.board?.find((x) => x.c === 'MA');
ok(ma?.hf >= 1 && ma.rally >= 1 && s.best?.n >= 1, `today's board counts high-fives and rallies per country (${JSON.stringify(ma)})`);
process.exit();
