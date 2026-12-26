# Krikbuzz Live

[![ci](https://github.com/Rishab2245/krikbuzz-live/actions/workflows/ci.yml/badge.svg)](https://github.com/Rishab2245/krikbuzz-live/actions/workflows/ci.yml)

**Live:** https://krikbuzz-live-d0ae.onrender.com · **Design:** [ARCHITECTURE.md](ARCHITECTURE.md) · **Metrics:** [/api/metrics](https://krikbuzz-live-d0ae.onrender.com/api/metrics) · **Health:** [/api/health/details](https://krikbuzz-live-d0ae.onrender.com/api/health/details)

A real-time cricket match centre. An always-live simulated match (`demo`) bowls a ball roughly every 2–2.75 seconds, forever. Every ball is stored with a sequence number and pushed to every connected fan over WebSockets. Fans who drop off get every missed ball, in order, when they reconnect. Around the feed there's AI commentary, over-by-over predictions with a live leaderboard, moderated fan chat and "Ask the match".

- **Stack:** Node 22 + Express 5, `ws`, Postgres (embedded PGlite locally, any Postgres in production), optional Redis pub/sub, React 19 + Vite, any OpenAI-compatible LLM (Groq, Gemini, OpenRouter, Ollama...)
- **Tests:** 121 server tests (unit, contract, WebSocket replay, two-instance scale-out, win-probability model, metrics), 18 browser tests (Playwright, with axe accessibility checks), plus load tests and a two-instance check on real Redis and Postgres. CI runs all of them on every push

## What a fan sees

| Feature | What it does |
|---|---|
| Live scoreboard | score, run rates, target and required rate, batters and bowler, this over, **live win probability bar** |
| Ball-by-ball feed | AI commentary per ball, end-of-over cards with runs in the over, **filters: All / Wickets & boundaries / Overs**, AI innings summaries with 3 highlights |
| Celebrations | "FOUR!", "SIX!" and "WICKET!" bursts on the scoreboard (switched off under `prefers-reduced-motion`), screen-reader announcements |
| Scorecard | batting, bowling, extras, fall of wickets, **partnership bars** |
| Charts | **win-probability worm** across both innings, **worm** (cumulative runs with wicket markers), **Manhattan** (runs per over) |
| Predict & Leaders | pick the runs bucket for an upcoming over, locked on its first ball; **follow your pick live, ball by ball**; decided the moment the over reaches 11 runs (it can only end 11+), otherwise after its last ball; 10/3/0 points, live leaderboard |
| Chat | rate limited (5 per 10 s), two-layer moderation (local filter + AI), 422 with a reason |
| Ask the match | grounded answers from the scorecard, refusals for anything it can't know, voice input and read-aloud |
| Extras | dark mode (follows the system), share the score (Web Share or clipboard), wicket push alerts, installable PWA that opens offline |

## Feature status

"Verified live" means checked against the deployed site on 23 December 2026. Test files are in `server/test`, browser tests in `e2e/tests`.

| Brief item | Status | Where it's tested |
|---|---|---|
| M1 Auth and roles | Done, verified live (fan login, 401 and 403 on `/simulate`) | `contract.test.js` |
| M2 Sequenced balls and scorecard | Done, verified live | `sim.test.js`, `scorecard.test.js`, `contract.test.js`, `pacing.test.js` |
| M3 Fan-out under 1 s, reconnect replay | Done, verified live | `realtime.test.js`, `scripts/loadtest.js` (also run in CI) |
| M4 Predictions and leaderboard | Done, verified live | `predictions-chat.test.js` |
| M5 Chat rate limit (429) and moderation (422) | Done; rate limit and local filter verified live. The AI layer is tested with a fake LLM and needs `LLM_API_KEY` | `predictions-chat.test.js`, `ai.test.js` |
| M6 AI commentary that never blocks, grounded Ask with refusals | Done; Ask, refusals and template commentary verified live. LLM wording needs `LLM_API_KEY` | `ai.test.js`, `contract.test.js`, `scripts/llm-smoke.js` |
| M7 UX and accessibility | Done; keyboard focus styles, ARIA roles and labels, live regions, reduced motion, dark mode. Every tab and the login dialog have no serious or critical axe violations in light or dark; screen readers were not tested | `e2e/tests/match.spec.js`, `e2e/tests/a11y.spec.js` (also run in CI) |
| G1 Two instances over Redis | Done, verified in CI with real Redis 7 and Postgres 16: two server processes, plus the full `docker-compose.yml` stack behind nginx. The live site runs one instance without Redis | `scaleout.test.js` (mock), `scripts/scaleout-check.js` and the compose load test (CI) |
| G2 AI innings summary with 3 highlights | Done; template version verified live, LLM wording needs `LLM_API_KEY` | `ai.test.js` |
| Bonus: wicket push | Done; delivery to a device has no automated test | – |
| Bonus: offline PWA | Done; no automated test | – |
| Bonus: voice Ask | Done in browsers with the Web Speech API; no automated test | – |

**AI without a key:** when `LLM_API_KEY` is not set, as on the live site today, commentary and summaries use templates, Ask uses keyword routing with computed answers, and moderation uses the local filter only.

### Win probability: computed, never guessed

`server/src/cricket/winprob.js` (shared with the client) replays the rest of the match hundreds of times from the current state using the **same ball-outcome model the simulator bowls with**, and counts who wins. No LLM is involved and the result is seeded, so the same state always gives the same number. Tests check it's near 50% before the first ball, monotonic in wickets, above 95% when 1 run is needed off 6 balls, and exactly 0 or 100% once the match is decided.

### Match pace

The brief requires at least one ball every 3 seconds, so the gap is capped at 2.75 s (leaving room for the database write), but it isn't a metronome: 2.0–2.5 s after ordinary balls, a beat longer after a boundary, the longest after a wicket or at the end of an over (`server/src/cricket/pacing.js`).

## Quick start

```bash
npm run install:all
npm run build             # builds the client into client/dist
npm start                 # http://localhost:4000 (API, WebSocket hub, simulator and the built client)
```

No database or Redis is needed to run locally. Without `DATABASE_URL` the server uses PGlite, a real Postgres compiled to WASM, and stores data in `server/data/pglite`. Without an LLM key every AI feature falls back to deterministic output built from the same data, so the app is fully usable offline.

For development with hot reload, run `npm run dev:server` and `npm run dev:client`, then open http://localhost:5173. Vite proxies `/api` and `/ws` to the server.

## Test logins

| Where | Role | Email | Password |
|---|---|---|---|
| Live site and local | fan | `fan@krikbuzz.test` | `Fan@12345` |
| Local only | admin | `admin@krikbuzz.test` | `Admin@123` |
| Live site | admin | given to evaluators privately | given to evaluators privately |

- `Admin@123` is only the local default. On the live site Render generates the admin password.
- Everyone using the demo fan shares its chat limit and its one prediction per over. To play on your own, sign up; every new account is a `fan`.
- Both accounts are created at startup. Override them with `DEMO_FAN_EMAIL` / `DEMO_FAN_PASSWORD` and `ADMIN_EMAIL` / `ADMIN_PASSWORD`.

## Turning the LLM on

Copy `server/.env.example` to `server/.env` and set:

```
LLM_BASE_URL=https://api.groq.com/openai/v1
LLM_API_KEY=gsk_...
LLM_MODEL=llama-3.1-8b-instant
```

## Architecture

The full design write-up (data model, life of a ball, AI guardrails, security, scaling, trade-offs) is in [ARCHITECTURE.md](ARCHITECTURE.md).

```mermaid
flowchart LR
  subgraph Instance["API instance (×N)"]
    SIM[Ball simulator<br/>engine.js] -->|1. INSERT ball| PG[(Postgres)]
    SIM -->|2. publish| BUS{{Event bus}}
    BUS --> HUB[WebSocket hub<br/>/ws]
    BUS --> LIVE[Live state cache<br/>scorecard]
    SIM -.->|3. async| AI[Commentary queue<br/>LLM + guardrails]
    SIM -.->|async| PRED[Prediction settlement]
    AI --> BUS
    API[REST API] --> PG
    API --> LIVE
  end
  BUS <-->|REDIS_URL set| REDIS[(Redis pub/sub)]
  HUB <--> FANS[Fans: React PWA]
  API <--> FANS
```

- **Ball simulator** (`server/src/cricket/sim.js`): a pure state machine for legal and illegal deliveries, strike rotation, overs, wickets, the second innings and the result. The engine (`server/src/engine.js`) runs it on a timer. When a game ends the next game starts on the very next tick, so the feed never pauses. `seq` keeps increasing across games.
- **Write then publish:** every ball is written to Postgres before it is published. Fan-out, commentary, prediction settlement, innings summaries and wicket push all happen after that, and none of them can delay the next ball.
- **Event bus** (`server/src/realtime/bus.js`): in-memory for one instance, Redis pub/sub when `REDIS_URL` is set. A Redis `SET NX PX` lock makes sure only one instance drives the simulator. Every instance fans out to its own sockets.
- **WebSocket hub** (`server/src/realtime/hub.js`): serialises each event once and sends the same string to every socket in the match room. Slow consumers are dropped (they reconnect and replay) and dead sockets are reaped by ping/pong.
- **Scorecard** (`server/src/cricket/scorecard.js`): one pure function from balls to scorecard. The client imports the same file through a Vite alias, so the UI and the API can never disagree.

## API contract

| Method | Path | Auth | Notes |
|---|---|---|---|
| GET | `/api/health` | – | `{ "status": "ok" }` (`/api/health/details` has instance, db, bus, llm and socket count) |
| POST | `/api/auth/signup` | – | `{email,password,name}` → `201 { token, user }`; 409 duplicate, 400 invalid |
| POST | `/api/auth/login` | – | `{email,password}` → `{ token, user }`; 401 bad credentials |
| GET | `/api/auth/me` | Bearer | current user |
| GET | `/api/matches` | – | `{ matches: [...] }` with live score |
| GET | `/api/matches/:id` | – | match, current game, scorecard, `predictionWindow` |
| GET | `/api/matches/:id/balls?since=<seq>` | – | `{ balls: [...] }`, every ball with `seq > since`, ascending (optional `limit`) |
| GET | `/api/matches/:id/scorecard` | – | full scorecard of the current game |
| POST | `/api/matches/:id/predictions` | fan | `{innings, over, bucket}`, bucket `0-5`, `6-10` or `11+` → 201; 409 locked or duplicate |
| GET | `/api/matches/:id/predictions/me` | fan | your predictions and their points |
| GET | `/api/matches/:id/leaderboard` | – | `{ leaderboard: [{rank,name,points,exact,predictions}] }` |
| GET / POST | `/api/matches/:id/chat` | POST: fan | `{text}` → 201; **429** rate limit; **422** blocked by moderation |
| POST | `/api/matches/:id/ask` | optional | `{question}` → `{ answer, intent, refused, source, asOfSeq }` |
| GET | `/api/matches/:id/summaries` | – | AI innings summaries (G2) |
| POST | `/api/matches/:id/simulate` | **admin** | `{action: step \| pause \| resume \| speed \| inject \| new_game}`; 401 without token, 403 for fans |
| GET / POST | `/api/push/public-key`, `/api/matches/:id/push/subscribe` | – | Web Push for wickets (bonus) |

`over` is 0-indexed, the same as the `over` field on balls: the ball labelled `3.4` is in `over: 3`, and the next over to predict is `over: 4`. `GET /api/matches/demo` returns the currently open window in `predictionWindow`.

### WebSocket: `/ws?matchId=demo&since=<seq>`

Every message is JSON. Balls look like this:

```json
{ "type": "ball", "seq": 812, "game": 4, "innings": 2, "over": 3, "ball": 4, "label": "3.4",
  "batter": "Aditya Sen", "bowler": "Manav Desai", "runs": 4, "extras": 0, "extraType": null,
  "legal": true, "boundary": 4, "wicket": null, "total": 4,
  "score": { "runs": 37, "wickets": 1, "overs": "3.4", "legalBalls": 22, "runRate": 10.09, "target": 71 },
  "ts": 1797927925531, "commentary": null }
```

Other message types: `hello` (sent on connect, includes `latestSeq`), `replay_done`, `commentary` (`{seq, text, source}`), `chat`, `over_result`, `leaderboard`, `summary`, `innings_start`, `game_start`. A client can send `{"type":"ping","t":<ms>}` and gets back a `pong` with `serverTime`. The load test uses it to correct for clock skew.

## How a reconnecting fan gets every missed ball

1. The client always remembers the highest `seq` it has seen. On reconnect it opens `/ws?matchId=demo&since=<lastSeq>`. Reconnect uses exponential backoff with jitter (0.4 s to 8 s), so after a deploy the fans don't all reconnect at the same moment.
2. The hub adds the socket to the match room **first**, in catching-up mode. Live events arriving now are buffered, not sent.
3. It reads the missed balls (`seq > since`) from a 600-ball in-memory ring, or from Postgres if the gap is bigger, and sends them in order, marked `replay: true`.
4. It flushes the buffer, skipping any `seq` it already sent, sends `replay_done`, and switches the socket to live.

Because a ball is written to the database before it is published, anything published after step 2 is in the buffer and anything published before it is in the database or the ring. Nothing falls between the two, and the `seq` check removes the overlap. `test/realtime.test.js` and the load test both verify this: no gaps, no duplicates, strictly increasing.

The REST endpoint `GET /balls?since=` gives the same guarantee for polling clients. The PWA also keeps the last scorecard in `localStorage` and in the service worker cache, so the score still opens when the phone is offline.

## How the AI is kept from inventing stats

The rule is: code computes every fact, the model only words it, and anything the model writes is checked before a fan sees it.

- **Commentary (M6a).** The model gets only the ball's own JSON (bowler, batter, runs, extras, wicket, score) and is asked for one line. `lineMatchesBall()` then checks the line:
  - The only numbers allowed are the exact score string, the over label, and this ball's runs and extras. A real number put in the wrong place, such as the team score given as a batter's score, is rejected.
  - Words that claim an event must match the ball: *six*, *four*, *wicket*, *dot*, *wide*, *no-ball*.
  - The line can't name a squad player who isn't involved in the ball.

  Lines that fail are replaced with a template line built from the same data. Commentary runs in a per-match queue after the ball is broadcast, so it never blocks the feed. If the model falls behind, older balls get template lines and AI is kept for the latest one.
- **Ask the match (M6b).** A keyword router maps the question to one of 17 intents: score, top scorer, best bowler, economy, required rate, boundaries, extras, last wicket, partnership, a player's figures, and so on. If no keyword matches, the model is asked to pick an intent from that fixed list. Then **code computes the answer** from the stored scorecard. The model may rephrase it, but the rephrased version must contain exactly the same numbers; otherwise the computed text is returned. Anything outside the data (career stats, weather, "who will win") gets a fixed refusal. Each answer carries `asOfSeq`, the ball it was computed at.
- **Innings summary (G2).** Code picks the facts and the 3 highlights (top bat, best spell, biggest over). The model rewrites the wording. Each rewritten sentence must keep the same numbers and the same player names as the sentence it replaces, so a real number can't be moved onto the wrong player.
- **Moderation (M5).** A local filter (English and Hinglish abuse, spelled-out letters, leetspeak, threats) blocks the obvious cases in microseconds. An LLM classifier handles subtler insults. If the LLM is down, chat fails open to the local filter. That's a deliberate choice: chat stays usable during a big match.
- **Resilience.** Every LLM call has a timeout, at most 4 calls run at once, and a circuit breaker pauses LLM calls for 30 s after 3 failures in a row. The match never waits for a model.

`server/scripts/llm-smoke.js` runs every AI feature against a real model and prints what the model produced next to what the guardrails kept. It was run against local Llama 3.1 8B (Ollama). That run caught a "dot ball" line for a 2-run ball, and a summary that credited the team's boundaries to one batter. Both are now rejected by the checks above and covered by unit tests.

## Predictions

- Before an over starts, a fan picks a runs bucket for it: `0-5`, `6-10` or `11+`. Any over that hasn't started can be predicted, including all of the second innings while the first is still going.
- **Locking:** the insert is a single statement, `INSERT ... WHERE NOT EXISTS (a ball of that over)`, so a prediction can't slip in after the first ball is stored. Settlement also voids anything created after the over's first ball, in case of a race.
- **One per fan per over:** enforced by a `UNIQUE (match, user, game, innings, over)` constraint. A burst of 5 parallel submissions gives exactly one 201 and four 409s (tested).
- **Scoring as soon as the result is certain:** the moment an over reaches 11 runs it can only end 11+, so it's scored on that ball; otherwise it's scored after the over's last ball. 10 points for the right bucket, 3 for the neighbouring bucket, 0 otherwise. One `UPDATE` per over, then a `leaderboard` event goes out over the socket. Overs that will never be bowled, because the innings ended early, are voided.

## What breaks first at 100,000 fans

Measured locally, one instance served 50 clients with p99 latency of 7 ms (see Testing). Going to 100k, these are the limits, in the order they'd hit:

1. **Fan-out CPU and memory on one Node process.** Sending each ball to 100k sockets takes roughly 100 to 300 ms of event-loop time, and each socket needs 20 to 50 KB of buffers. That pushes latency toward 1 s and memory past what one box should hold. Fix: run N hub instances (already supported, `docker-compose.yml`) at about 10 to 20k sockets each, behind an L4 load balancer.
2. **Reconnect storm after a deploy or network blip.** 100k replays all at once would hammer Postgres. Already mitigated by the in-memory ring of recent balls and jittered backoff. Next step: drain instances gradually and keep the ring in Redis.
3. **Prediction burst at the end of each over.** Up to 100k inserts in a few seconds. Postgres can take it with pooling (PgBouncer), but the right shape is to queue the writes (Redis stream, then batched inserts) and compute leaderboards incrementally in a Redis sorted set.
4. **Chat.** 100k people in one room is unreadable and O(n) fan-out per message. Fix: shard rooms of about 500 fans, slow mode, and sampled "top messages". The moderation LLM costs per message, so the local filter carries more of the load and the LLM verdict is cached for repeated text.
5. **Ask the match.** Per-fan LLM cost. Answers are deterministic for a given (intent, seq), so they can be cached per ball. The LLM is only needed to route odd phrasings.
6. **Redis pub/sub** is fine at one message per ball. Commentary is generated once per ball, not once per fan, so LLM cost does not grow with the audience.

## Testing

```bash
npm test                                              # 121 tests, ~30 s, no external services needed
npm ci --prefix e2e && (cd e2e && npx playwright install chromium)   # once, for the browser tests
npm run test:e2e                                      # 18 tests, ~1 min: builds the client and starts its own server on port 4000 (E2E_PORT to change)
node server/scripts/loadtest.js http://localhost:4000 50 30
node server/scripts/scaleout-check.js http://localhost:4001 http://localhost:4002   # two instances, same DATABASE_URL and REDIS_URL
LLM_BASE_URL=... LLM_MODEL=... node server/scripts/llm-smoke.js
```

| Suite | Covers |
|---|---|
| `sim.test.js`, `scorecard.test.js` | buckets and points, legal balls, strike rotation, wickets, innings end, chase result; a full random game keeps the scorecard consistent with the balls |
| `contract.test.js` | every endpoint in the brief: shapes, status codes, auth, admin-only simulate |
| `realtime.test.js` | fan-out to 20 sockets under 1 s; reconnect replay in order; big gaps served from the db; balls arriving *during* replay never duplicated or dropped; commentary sent after its ball |
| `predictions-chat.test.js` | locking, duplicates under a parallel burst, 10/3/0 scoring, leaderboard, chat 401/201/422/429 |
| `ai.test.js` | intent routing, grounded answers, refusals, rejection of invented or misplaced numbers, moderation layers, commentary queue never blocking |
| `scaleout.test.js` | two instances over Redis pub/sub: one simulator leader, cross-instance fan-out and replay, shared chat rate limit (Redis mock); web push keys agreed at startup |
| `winprob.test.js` | win-probability model sanity and determinism, chart series, partnerships adding up to the innings total |
| `pacing.test.js` | the ball gap never reaches 3 s at the default pace, and is longer after wickets than dots |
| `engine.test.js` | admin safeguards: a pause ends after 2 minutes, speed changes can't hold back the next ball, always a ball within 3 s |
| `metrics.test.js` | `/api/metrics` counts fan-out, socket writes, chat outcomes and Ask sources |
| `e2e/tests/match.spec.js` | in Chromium, against the real server: the scoreboard and feed update live; sign up through the dialog; a prediction for the next over is locked, followed live, then scored; chat posts, and an abusive message shows why it was blocked; Ask answers the score and refuses the election; the three charts; the dark theme survives a reload; no tab scrolls sideways on a 375px or 320px phone |
| `e2e/tests/a11y.spec.js` | axe on every tab, the login and signup dialog and the phone layout, in light and dark: fails on any serious or critical violation (contrast, labels, roles). axe can't judge text on the scoreboard's gradient or one-character ball chips, so those colours are chosen by hand |

CI (`.github/workflows/ci.yml`) runs four jobs on every push:

- **test**: runs the suite, builds the client, boots the real server and runs a 40-client load test with reconnects.
- **e2e** (M7): installs Chromium, builds the client, starts the server with a ball about every 0.4 s and runs the browser and axe tests. The Playwright report is kept when a test fails.
- **scaleout** (G1): starts two server processes at the same moment on an empty Postgres 16 with a real Redis 7, then runs `scripts/scaleout-check.js`. It checks that exactly one instance drives the match, 20 clients split across both get identical balls with no gaps in under 1 s, an account made on A can log in on B, the 6th chat message gets 429 when messages alternate between A and B, and a fan who drops from A and reconnects to B gets every missed ball.
- **compose**: builds and starts `docker-compose.yml` and runs the 40-client load test through nginx.

Load test against the deployed Render instance (26 December 2026, 50 clients for 45 s from India to Oregon; 17 dropped and reconnected mid-test):

```
latency ms  p50=143  p95=175  p99=178  max=244
deliveries over 1000ms: 0
every client ended on the same latest seq (133500): true
ordering: no gaps, no duplicates
PASS
```

Load test result on a laptop (50 clients for 30 s; 17 clients dropped and reconnected mid-test):

```
latency ms  p50=3  p95=6  p99=7  max=8
deliveries over 1000ms: 0
every client ended on the same latest seq (31): true
ordering: no gaps, no duplicates
PASS
```

## Observability

`GET /api/metrics` serves Prometheus text with no extra dependency (`server/src/metrics.js`):

| Metric | Why it matters |
|---|---|
| `krikbuzz_ball_fanout_seconds` (histogram) | time from ball creation to the last socket write: the < 1 s requirement as an alertable number |
| `krikbuzz_ws_connections`, `krikbuzz_ws_messages_sent_total` | load per instance, for autoscaling |
| `krikbuzz_ws_slow_consumers_dropped_total` | sockets cut off for falling more than 1 MB behind |
| `krikbuzz_commentary_total{source}` | AI vs template commentary: a rising template share means the LLM is slow or down |
| `krikbuzz_chat_messages_total{result}` | posted / blocked / rate limited |
| `krikbuzz_ask_total{source,refused}` | how often Ask answers from data, rephrases with AI, or refuses |

`GET /api/health/details` shows the instance, database, bus, LLM status and simulator state.

## Deploy

- **Render:** `render.yaml` sets up a free web service plus a free Postgres. Render generates `JWT_SECRET` and `ADMIN_PASSWORD`; add `LLM_API_KEY` in the dashboard to turn the AI on. Free web services sleep after 15 minutes without inbound traffic, so the server pings its own public URL (`RENDER_EXTERNAL_URL`) every 10 minutes to keep the match live. On a paid plan, set `KEEP_ALIVE=off`.
- **Docker:** `docker compose up --build` runs two API instances, nginx, Postgres and Redis on http://localhost:8080 (G1).
- **Any Node host:** `npm run install:all && npm run build && npm start`, with `DATABASE_URL`, `JWT_SECRET` and the LLM variables set.

## Bonus features

- **Web Push on wickets:** tap the bell. VAPID keys are generated once and stored in the database. Push needs HTTPS (or localhost).
- **PWA:** installable. The service worker caches the app shell and match data, and the app keeps a scorecard snapshot, so the last score opens offline and catches up when the connection returns.
- **Voice "Ask the match":** a mic button using the Web Speech API (Chrome, Edge, Safari), with an option to read answers aloud.
- **Admin panel:** shown in the UI for admins. Step, inject a six or a wicket, pause, change speed, start a new game. A pause ends by itself after 2 minutes and the speed must be 300 to 2900 ms, so an admin can't stall the demo.

## Project layout

```
server/src
  cricket/     sim.js (state machine), scorecard.js and winprob.js (shared with client), pacing.js, teams.js
  realtime/    bus.js (memory / redis), hub.js (websocket fan-out + replay)
  ai/          llm.js, commentary.js, ask.js, moderation.js, summary.js
  engine.js    drives the demo match; write -> publish -> async side jobs
  liveState.js per-instance cache of the current game's scorecard
  predictions.js, push.js, auth.js, metrics.js, app.js (routes), server.js (wiring)
server/test    vitest suites (see above)
server/scripts loadtest.js, scaleout-check.js, llm-smoke.js
e2e/           Playwright browser tests and axe checks (own package.json)
client/src     React app: useMatchFeed.js (fetch + socket + reconnect), components/
```

## Known limitations and trade-offs

The reasoning behind the main design choices, and what each one costs, is in [ARCHITECTURE.md](ARCHITECTURE.md#12-trade-offs). Current limits:

- The demo match is the only match. The data model (match id on every table) supports more.
- JWTs are stateless (7-day expiry). Roles are re-read from the database on each request (cached for 30 s), so demoting an admin takes effect quickly. There's no refresh-token rotation.
- Without Redis the chat rate limit is per instance. With `REDIS_URL` set it's a shared sliding window.
- With several instances, the admin controls (`/simulate`) only work on the instance driving the match. Behind a load balancer a request can reach the other one, where pause and speed have no effect and step or inject can fail. The fix is to forward admin commands over Redis.
- If the instance driving the match stops, another takes over once its lock expires, so the feed can pause for up to about 13 seconds. Fans miss no balls.
- Moderation fails open to the local filter when the LLM is unavailable.
