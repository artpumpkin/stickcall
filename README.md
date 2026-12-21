# Stick Call

High-five a friend or a stranger as a stick figure. MediaPipe estimates poses on the device. The relay forwards 140-byte skeleton frames and game events. Camera video and microphone audio are never streamed to the other player.

[Try Stick Call](https://stickcall.lachkar.me)

![Stick Call preview](public/og.png)

## Run locally

Use Node.js 24 and npm. The first build fetches Google's Pose Landmarker Lite model and copies the installed MediaPipe WASM runtime into ignored directories.

```sh
npm ci
npm run build
npm start
```

Open http://localhost:8787. Run `npm run smoke` in a second terminal against a fresh local server to check pairing and the relay. For development, keep the server running and use `npm run dev` for the frontend.

Open `/?selftest` in two tabs to run a full call with scripted skeletons instead of the camera.
`/?selftest=upper` hides the scripted legs, like a seated player; the renderer then draws stand-in legs (`withLegs` in `render.ts`).

## Layout
- `src/` browser app: `pose.ts` (camera lifecycle, model download with progress, One Euro filter, wire format,
  seq-clocked partner interpolation, mirror score), `render.ts` (layout, figure styles, hats and trails, court, net,
  balloon, burst, emoji sprites), `rounds.ts` (scored rounds: countdown, freeze, scoring), `prompts.ts` (round prompts,
  `TEAM_PROMPTS`), `gear.ts` (flag passport, hats, trails), `clip.ts` (MP4 export through WebCodecs/Mediabunny),
  `net.ts`, `main.ts` (screens, state machine, loop, carousel, leaderboard, passport dialog, PWA)
- `src/tokens.css` design tokens ("midnight arcade court"; fonts self-hosted via @fontsource), `src/style.css`,
  `src/legal.css` + `src/legal.ts` for `terms.html`, `privacy.html`, `404.html`
- `public/`: `sw.js` (service worker: network-first pages, cache-first hashed assets and the versioned
  `/mpwasm/<version>/` runtime + model), `manifest.webmanifest`, icons, `og.png`, `robots.txt`, `sitemap.xml`, `llms.txt`
- SEO/GEO: `index.html` carries JSON-LD (WebSite, WebApplication, HowTo, FAQPage) matching the visible how-to and FAQ
- `server/index.js` static files + WebSocket relay: matching, 60 s sessions, prompts and round results, stay/next,
  high-five confirmation, balloon hits, style and gear forwarding, reports, rate limits, stats and today's board in `data/stats.json`
- `server/ball.js` balloon flight (shared with the browser) · `server/pose.js` wire-format encoder/decoder
- `server/bot.js` demo partner (always labelled) used after 8 s with nobody online
- `scripts/smoke.mjs` protocol tests against a running server (`URL=ws://host/ws node scripts/smoke.mjs`)

## Wire format
`[0]` type 1 · `[1..2]` seq u16 LE (sender clock: `floor(ms / 66.7)`) · `[3..134]` 33 × (x u16, y u16) · `[135..139]` visibility bits.
Coordinates are body-relative: origin mid-shoulder, unit shoulder width, range ±8.

Balloon rally (`server/ball.js`, shared with the browser): the server serves `{t:'ball', x, y, vx, vy, by, rally}` in each player's own frame (you on the left, x < 0; units of the figure scale from the net and the shoulder line). Both sides compute the same closed-form flight. A browser that touches it sends `{t:'hit', x, y, tx, h}`; the server checks side and distance, relays the new flight, and sends `{t:'drop', you, rally}` when it lands.

Scored rounds (`src/rounds.ts`): each `prompt` starts a round; 11 s later (after a 3-2-1) the browser freezes the figures and sends `{t:'score', i, v}` (0-100, its own player only). The server pairs both scores and sends `{t:'result', i, you, them}`, or after 2.5 s with whatever arrived. Prompts 1, 2 and 6 are team rounds (`TEAM_PROMPTS`).

Today's board: `stats.today` (in `data/stats.json`) keeps high-fives and the longest rally per country since midnight UTC, plus the day's longest rally; `/api/stats` returns it as `board`, `best` and the caller's `you` country.

Flag passport (`src/gear.ts`, browser localStorage only): high-fives and stamped countries unlock hats and hand trails. The chosen gear travels as `{t:'gear', g}` (`hat | trail << 3`), arrives in `matched.gear` and is forwarded mid-call.

`{t:'style', s}` (0 Neon, 1 Sticker, 2 Pixel) sets your figure look; the server keeps it for the connection, sends it in `matched.style` and forwards changes mid-call. Styles are drawn in `render.ts` (`FIG_STYLES`).

`{t:'ended', reason:'upgrade'}` ends a demo-partner call because a real person showed up; a `matched` with them follows at once.

## Env
`PORT` (8787) · `HOST` · `DATA_DIR` · `IP_SALT` · `ADMIN_KEY` (enables `/api/funnel?key=…`) ·
`ALLOWED_ORIGINS` (WebSocket Origins, comma separated; localhost is always allowed) ·
`TRUST_PROXY=1` (trust CF / X-Forwarded-* headers from any peer, not only loopback and private addresses)


## Self-hosting

The default server listens on loopback. Review allowed origins, use HTTPS, keep the data directory outside the static root, and leave proxy trust disabled unless your ingress is controlled. Update the contact details, policies, canonical URLs and branding for your own service. Review moderation and reporting before opening matching to the public.

## License

Apache-2.0 © Salah-Eddine Lachkar. Third-party packages, fonts and the separately downloaded MediaPipe model remain subject to their respective terms. See [MediaPipe Pose Landmarker](https://ai.google.dev/edge/mediapipe/solutions/vision/pose_landmarker).
