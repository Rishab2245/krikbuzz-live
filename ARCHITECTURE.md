# Architecture

How Krikbuzz Live is put together, why it's shaped this way, and where it bends under load. For setup, the API contract and test results see [README.md](README.md).

## 1. System overview

```mermaid
flowchart LR
  subgraph Instance["API instance (×N)"]
    SIM[Ball engine<br/>engine.js] -->|1. INSERT ball| PG[(Postgres)]
    SIM -->|2. publish| BUS{{Event bus}}
    BUS --> HUB[WebSocket hub<br/>/ws]
    BUS --> LIVE[Live state cache<br/>scorecard]
    SIM -.->|3. async| AI[Commentary queue<br/>LLM + guardrails]
    SIM -.->|async| PRED[Prediction settlement]
    SIM -.->|async| SUM[Innings summary · wicket push]
    AI --> BUS
    PRED --> BUS
    API[REST API<br/>app.js] --> PG
    API --> LIVE
  end
  BUS <-->|REDIS_URL set| REDIS[(Redis pub/sub<br/>+ leader lock<br/>+ rate limits)]
  HUB <--> FANS[Fans: React PWA]
  API <--> FANS
  LLM[(Any OpenAI-compatible LLM)] -.-> AI
```

One Node process holds everything for one instance: the REST API, the WebSocket hub, the ball engine and the AI side jobs. Instances are identical. Add `REDIS_URL` and run more of them behind a load balancer (`docker-compose.yml` runs two behind nginx).

| Layer | Choice | Why |
|---|---|---|
| Server | Node 22, Express 5, `ws` | one event loop handles thousands of idle sockets cheaply; `ws` lets the hub serialise once and write the same string to every socket |
| Storage | Postgres (`pg`), PGlite locally | real SQL constraints do the hard work (unique predictions, atomic lock); PGlite is real Postgres in WASM, so local and tests need no install |
| Bus | in-memory or Redis pub/sub | same interface; Redis adds cross-instance fan-out, a leader lock and shared rate limits |
| Client | React 19 + Vite, PWA | small bundle (~85 KB gzip), service worker for offline, shares cricket logic with the server |
| AI | any OpenAI-compatible endpoint | Groq, OpenRouter, Ollama, Gemini all work by changing three env vars |

## 2. Code map

```
server/src
  cricket/sim.js         pure state machine: one outcome in, next state + delivery out
  cricket/scorecard.js   pure: balls -> scorecard (shared with the client)
  cricket/winprob.js     pure: Monte Carlo win probability (shared with the client)
  cricket/pacing.js      gap before the next ball (always < 3 s)
  engine.js              runs the match: write -> publish -> side jobs; leader lock
  realtime/bus.js        memory / Redis bus, leader lock, sliding-window rate limit
  realtime/hub.js        WebSocket rooms, reconnect replay, slow-consumer drop, heartbeats
  liveState.js           per-instance cache of the current game's scorecard
  predictions.js         place (atomic lock), settle (early or at over end), void, leaderboard
  ai/                    llm.js (timeouts, breaker), commentary, ask, moderation, summary
  auth.js, push.js, metrics.js, app.js (routes), server.js (wiring)
client/src
  useMatchFeed.js        load + socket + reconnect + replay + offline snapshot
  components/            Scoreboard, Feed, Scorecard, Charts, Predict, Leaderboard, Chat, Ask
```

The cricket rules live in pure functions with no I/O. That is why the scorecard, win probability and prediction window are identical on the server and in the browser (the client imports the same files through the `@cricket` Vite alias), and why they're easy to unit test.

## 3. Data model

| Table | Key | Notes |
|---|---|---|
| `users` | `id`, unique `email` | bcrypt hash, `role` is `fan` or `admin` (signup can only create fans) |
| `matches` | `id` (`demo`) | teams JSON, overs per innings |
| `balls` | **PK `(match_id, seq)`** | game, innings, over, ball; delivery JSON; `engine_state` JSON so any instance can resume the match; commentary + its source |
| `predictions` | **UNIQUE `(match_id, user_id, game, innings, over_no)`** | bucket, status `open/scored/void`, points, actual runs |
| `chat_messages` | `id` | only stored after moderation passes |
| `summaries` | `(match_id, game, innings)` | AI or template innings summary with 3 highlights |
| `push_subscriptions`, `settings` | | Web Push endpoints; VAPID keys generated once |

`seq` is the backbone: a per-match integer that only goes up, across innings and games. Every client remembers the highest `seq` it has seen, and every replay is "give me everything after N".

## 4. Life of a ball

```mermaid
sequenceDiagram
  participant E as Engine (leader)
  participant DB as Postgres
  participant B as Bus
  participant H as Hub (every instance)
  participant F as Fans
  participant Q as Side jobs
  E->>E: next outcome from sim.js
  E->>DB: INSERT ball (seq N) + engine_state
  E->>B: publish ball N
  B->>H: ball N
  H->>F: one JSON string, written to every socket in the room
  E-)Q: commentary, settle/decide predictions, summary, wicket push
  Q->>B: commentary N, over_result, leaderboard, summary
  B->>H: fan out the same way
```

- **Write, then publish.** A fan can never see a ball that isn't in the database, which is what makes reconnect replay exact.
- **Nothing slow sits before the next ball.** The LLM, prediction settlement and push all run after publish. If the model is slow, the ball still goes out on time and its commentary follows (or a template line does).
- **Pacing.** The gap before the next ball is 2.0–2.75 s: shorter after dots, longer after boundaries, wickets and the end of an over, never 3 s (the brief's limit).
- **One driver.** With Redis, `SET NX PX` on `krikbuzz:sim:demo` makes exactly one instance the engine. If it dies, the lock expires (10 s or slightly more) and another instance resumes from the last stored `engine_state`.
- **Starting together.** Instances can boot at the same moment on an empty database: a Postgres advisory lock makes them create the schema one at a time, and they all read back the same stored web push keys.

## 5. Reconnect without gaps

1. The client reconnects to `/ws?matchId=demo&since=<lastSeq>` with exponential backoff and jitter (0.4–8 s), so a deploy doesn't cause a thundering herd.
2. The hub joins the socket to the room **first**, in catching-up mode: live events are buffered, not sent.
3. It sends `seq > since` from a 600-ball memory ring, or from Postgres for bigger gaps, marked `replay: true`.
4. It flushes the buffer, skipping any `seq` already sent, sends `replay_done`, and goes live.

Because of write-then-publish, every ball is either in the store (published before step 2) or in the buffer (after it). The `seq` check removes the overlap. The realtime tests and the load test assert no gaps, no duplicates and strictly increasing `seq`.

## 6. AI without invented facts

The rule: **code computes every fact, the model only words it, and its words are checked before a fan sees them.**

| Feature | What the model sees | Check before display | Fallback |
|---|---|---|---|
| Commentary | this ball's JSON only | numbers must be this ball's runs/score/over; event words (six, wicket, dot, wide…) must match the ball; no uninvolved players | template line from the same data |
| Ask the match | a fixed intent list | code computes the answer from the scorecard; a rephrase must keep exactly the same numbers | the computed sentence; fixed refusal for anything outside the data |
| Innings summary | facts + 3 highlights chosen by code | each sentence keeps the same numbers and names as the one it replaces | template summary |
| Moderation | the message | local filter first (abuse, Hinglish, leetspeak, threats, insults aimed at people) | fail open to the local filter |

Every LLM call has a timeout, at most 4 run at once, and a circuit breaker stops calls for 30 s after 3 failures. `GET /api/metrics` reports how often each feature fell back.

## 7. Predictions

- **Lock:** `INSERT … WHERE NOT EXISTS (a ball of that over)` makes the check and the insert one statement, so nothing slips in after the first ball. The unique constraint makes double taps return 409.
- **Decide as soon as it's certain:** the engine keeps a running total for the over. The moment it reaches 11 the bucket can only be 11+, so predictions are scored on that ball. Otherwise they're scored after the over's last ball, which then also records the real total.
- **Scoring:** 10 for the right bucket, 3 for a neighbouring one, 0 otherwise, in one `UPDATE`. Then a `leaderboard` event goes out.
- **Void:** overs that will never be bowled (innings ended early) are voided.

## 8. Win probability

`winprob.js` replays the rest of the match hundreds of times from the current state, using the same ball-outcome model the engine bowls with, and counts who wins. It is seeded, so the same state always gives the same number, and memoised per state, so the chart only computes each over once. No LLM is involved.

## 9. Security

- JWT (HS256) with the role re-read from the database (30 s cache), so a demoted admin loses access quickly. Signup can only create fans.
- bcrypt password hashes; constant-time path for unknown emails (dummy hash) so login timing doesn't reveal accounts.
- zod validation on every body; parameterised SQL everywhere.
- Rate limits: auth attempts, chat (5 per 10 s, sliding window, shared in Redis), Ask.
- `/simulate` is admin only (401/403 tested). A pause resumes by itself after 2 minutes and speeds are limited to 300–2900 ms (400 otherwise), so a shared admin login can't break the 3-second rule.

## 10. Scaling to 100,000 fans

| Order it breaks | Why | Fix |
|---|---|---|
| 1. Fan-out on one process | ~100k socket writes per ball and 20–50 KB per socket | N hub instances at 10–20k sockets each behind an L4 balancer (supported today via Redis) |
| 2. Reconnect storms | everyone replays after a deploy | memory ring + jittered backoff today; next: ring in Redis, gradual drain |
| 3. Prediction burst at each over | up to 100k inserts in seconds | PgBouncer; then queue writes (Redis stream) and keep the leaderboard in a sorted set |
| 4. Chat | one room of 100k is unreadable and O(n) per message | shard rooms (~500), slow mode, cache moderation verdicts |
| 5. Ask | per-fan LLM cost | answers are deterministic per (intent, seq): cache per ball |

Commentary is generated once per ball, not once per fan, so AI cost doesn't grow with the audience.

## 11. Observability and delivery

- `GET /api/metrics` (Prometheus text): fan-out latency histogram, sockets, messages sent, slow consumers dropped, AI vs template commentary, chat outcomes, Ask sources.
- `GET /api/health/details`: instance, database, bus, LLM status, engine state and next ball delay.
- CI (`.github/workflows/ci.yml`) runs on every push: 121 tests, a client build and a 40-client load test with reconnects; 18 browser tests with axe accessibility checks (`e2e/`); two server processes on real Redis and Postgres checked by `scripts/scaleout-check.js`; and the `docker-compose.yml` stack load-tested through nginx.
- Deployed on Render from `render.yaml` (web service + Postgres). The server pings its own URL every 10 minutes so the free instance never sleeps mid-match.

## 12. Trade-offs

What was chosen, and what was given up for it.

| Decision | What it buys | What it costs |
|---|---|---|
| **PGlite locally, Postgres in production** | no install to run or test, and the same SQL in both | PGlite is one process on one connection, so races between instances don't show up locally. CI runs two instances on real Postgres and Redis to cover that |
| **Write, then publish** | a ball a fan has seen is always in the database, so replay is exact | every ball waits for one insert before it goes out, and if the database is down the match stops rather than sending balls that can't be replayed |
| **600-ball replay ring in memory** | a normal reconnect costs no query, so a reconnect storm doesn't land on Postgres | some memory per instance, and the ring is empty after a restart. Older gaps, and the first reconnects after a deploy, read from the database |
| **Moderation fails open to the local filter** | chat keeps working when the LLM is slow, down or not configured | during that time a politely worded insult that no local pattern matches gets through. Failing closed would block every fan because of a provider outage |
| **The LLM only rewords facts the code computed** | scores, numbers, events and player names are checked, and anything that fails is replaced by the template or computed line | flatter commentary, and some good lines are thrown away. The checks cover facts, not colour: "through the covers" is decoration in both AI and template lines, because the simulator doesn't record where the ball went |
| **Stateless JWT, no refresh rotation** | no session table, and any instance can verify a token | a stolen token works until it expires (7 days) and logout only happens in the browser. The role is re-read from the database with a 30 s cache, so a demotion doesn't wait for expiry |
| **Render free plan** | a public deployment at no cost | one small instance without Redis. It would sleep after 15 minutes without traffic, so it pings itself every 10; if it does stop, the first visitor waits for a cold start. The free Postgres expires 30 days after creation, so a longer-lived deployment needs a paid or external database |
| **3-second ball rule over realistic pace** | the feed is always moving and always testable | a real over takes minutes, this one takes about 15 seconds. The gap varies between 2.0 and 2.75 s so it still has some rhythm, and fans have less time to predict the next over |
| **Early settlement only for 11+** | fans get points mid-over when the result can't change | the other buckets wait for the last ball, because any over below 11 can still move up. The real total is filled in at the end of the over |
| **Monte Carlo win probability on the simulator's own model** | no training data, no fitted constants, and it matches how this match really behaves | it ignores who is batting or bowling, because the simulator does too, and it wouldn't transfer to real cricket. With 600 playouts it carries about ±2 points of sampling error; the fixed seed makes it repeatable, not more exact |
