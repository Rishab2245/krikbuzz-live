import http from 'node:http';
import { loadConfig } from './config.js';
import { createDb } from './db/index.js';
import { createStore } from './store.js';
import { createBus } from './realtime/bus.js';
import { createHub } from './realtime/hub.js';
import { createAuth } from './auth.js';
import { createLiveState } from './liveState.js';
import { createPredictions } from './predictions.js';
import { createEngine } from './engine.js';
import { createLlm } from './ai/llm.js';
import { createCommentator } from './ai/commentary.js';
import { createModerator } from './ai/moderation.js';
import { createAsk } from './ai/ask.js';
import { createPush } from './push.js';
import { createApp } from './app.js';
import { createMetrics } from './metrics.js';
import { DEMO_MATCH_ID, DEMO_TEAMS, demoMatchRow } from './cricket/teams.js';

/**
 * Wires everything together. Used by src/index.js and by the test suite
 * (tests pass overrides such as an in-memory db, a fake llm, a fast simulator).
 */
export async function startServer(overrides = {}, deps = {}) {
  const cfg = loadConfig(overrides);
  const log = deps.log || console;

  const db = deps.db || (await createDb(cfg));
  const store = createStore(db);
  const bus = await createBus(cfg, log, deps.Redis);
  const auth = createAuth({ cfg, db });
  await auth.ensureAdmin();
  await auth.ensureDemoFan();
  await store.ensureMatch(demoMatchRow(cfg.oversPerInnings));

  const metrics = createMetrics();
  const commentaryTotal = metrics.counter('krikbuzz_commentary_total', 'Commentary lines published, by source (ai or template fallback)');
  bus.subscribe((e) => { if (e?.type === 'commentary') commentaryTotal.inc({ source: e.source }); });
  const llm = deps.llm !== undefined ? deps.llm : createLlm(cfg, log);
  const live = createLiveState({ store, bus });
  const predictions = createPredictions({ db, bus, log });
  const commentator = createCommentator({
    llm, store, bus, log, rosterNames: DEMO_TEAMS.flatMap((t) => t.players),
  });
  const moderate = createModerator({ llm, log });
  const ask = createAsk({ llm, log });
  let push = null;
  try {
    push = await createPush({ cfg, db, log });
  } catch (err) {
    log.warn?.('push disabled:', err.message);
  }

  const engines = {};
  engines[DEMO_MATCH_ID] = createEngine({
    matchId: DEMO_MATCH_ID, store, bus, predictions, commentator, push, llm, cfg, log, rng: deps.rng,
  });
  await engines[DEMO_MATCH_ID].init();

  const ctx = { cfg, db, store, bus, auth, live, predictions, engines, moderate, ask, push, log, metrics, hub: null };
  const app = createApp(ctx);
  const server = http.createServer(app);
  ctx.hub = createHub({ server, bus, store, log, metrics });
  metrics.gauge('krikbuzz_ws_connections', 'Open WebSocket connections on this instance', () => ctx.hub.connections());
  metrics.gauge('krikbuzz_process_uptime_seconds', 'Process uptime', () => Math.round(process.uptime()));
  metrics.gauge('krikbuzz_process_heap_bytes', 'V8 heap used', () => process.memoryUsage().heapUsed);

  await new Promise((resolve) => server.listen(cfg.port, resolve));
  const port = server.address().port;

  if (cfg.simulator) Object.values(engines).forEach((e) => e.start());

  async function close() {
    Object.values(engines).forEach((e) => e.stop());
    await ctx.hub.close();
    await new Promise((r) => server.close(() => r()));
    await bus.close();
    if (!deps.db) await db.close();
  }

  return { cfg, app, server, port, ctx, close };
}
