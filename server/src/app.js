import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import cors from 'cors';
import { z } from 'zod';
import { publicUser } from './auth.js';
import { BUCKETS } from './cricket/sim.js';
import { createRateLimiter } from './lib/rateLimit.js';

const signupSchema = z.object({
  email: z.string().trim().email().max(200),
  password: z.string().min(6, 'password must be at least 6 characters').max(200),
  name: z.string().trim().min(1).max(50),
});
const loginSchema = z.object({ email: z.string().trim().email(), password: z.string().min(1).max(200) });
const predictionSchema = z.object({
  innings: z.coerce.number().int().min(1).max(2),
  over: z.coerce.number().int().min(0),
  bucket: z.enum(BUCKETS),
});
const chatSchema = z.object({ text: z.string().trim().min(1, 'message is empty').max(280) });
const askSchema = z.object({ question: z.string().trim().min(2).max(300) });
const simulateSchema = z.object({
  action: z.enum(['step', 'pause', 'resume', 'speed', 'new_game', 'inject', 'status']).default('step'),
  intervalMs: z.coerce.number().int().min(300).max(2900).optional(), // under the 3 s rule
  outcome: z.object({
    kind: z.enum(['run', 'wicket', 'wide', 'noball', 'legbye', 'bye']),
    runs: z.coerce.number().int().min(0).max(6).optional(),
    how: z.enum(['caught', 'bowled', 'lbw', 'run out', 'stumped']).optional(),
  }).optional(),
});

const parse = (schema, body) => {
  const r = schema.safeParse(body ?? {});
  if (!r.success) {
    const err = new Error(r.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '));
    err.status = 400;
    throw err;
  }
  return r.data;
};

export function createApp(ctx) {
  const {
    cfg, store, auth, predictions, live, engines, moderate, ask, push, bus, hub, log = console,
  } = ctx;
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(cors({ origin: cfg.corsOrigin === '*' ? true : cfg.corsOrigin.split(',') }));
  app.use(express.json({ limit: '16kb' }));
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });

  const chatLimiter = createRateLimiter({ limit: cfg.chatLimit, windowMs: cfg.chatWindowMs, shared: bus.slidingWindow, prefix: 'krikbuzz:chat' });
  const authLimiter = createRateLimiter({ limit: 30, windowMs: 60_000 });
  const askLimiter = createRateLimiter({ limit: 20, windowMs: 60_000 });

  // ---- health -------------------------------------------------------------
  app.get('/api/health', (_req, res) => res.json({ status: 'ok' }));
  const chatTotal = ctx.metrics?.counter('krikbuzz_chat_messages_total', 'Chat submissions by outcome');
  const askTotal = ctx.metrics?.counter('krikbuzz_ask_total', 'Ask-the-match answers by source and whether they were refusals');
  app.get('/api/metrics', (_req, res) => {
    res.type('text/plain; version=0.0.4').send(ctx.metrics ? ctx.metrics.render() : '');
  });

  app.get('/api/health/details', (_req, res) => res.json({
    status: 'ok',
    instance: cfg.instanceId,
    db: ctx.db.kind,
    bus: bus.kind,
    llm: cfg.llmEnabled ? cfg.llmModel : 'off (template fallbacks)',
    sockets: hub ? hub.connections() : 0,
    engines: Object.values(engines).map((e) => e.status()),
  }));

  // ---- auth ---------------------------------------------------------------
  const limitAuth = async (req, res, next) => {
    const r = await authLimiter.hit(req.ip);
    if (!r.allowed) return res.status(429).json({ error: 'Too many attempts, try again shortly' });
    return next();
  };

  app.post('/api/auth/signup', limitAuth, async (req, res) => {
    const body = parse(signupSchema, req.body);
    const user = await auth.signup(body);
    if (!user) return res.status(409).json({ error: 'An account with this email already exists' });
    return res.status(201).json({ token: auth.sign(user), user: publicUser(user) });
  });

  app.post('/api/auth/login', limitAuth, async (req, res) => {
    const body = parse(loginSchema, req.body);
    const user = await auth.login(body);
    if (!user) return res.status(401).json({ error: 'Invalid email or password' });
    return res.json({ token: auth.sign(user), user: publicUser(user) });
  });

  app.get('/api/auth/me', auth.requireAuth, (req, res) => res.json({ user: publicUser(req.user) }));

  // ---- matches ------------------------------------------------------------
  app.get('/api/matches', async (_req, res) => {
    const rows = await store.listMatches();
    const matches = await Promise.all(rows.map(async (m) => {
      const card = await live.card(m.id);
      const cur = card?.innings.at(-1);
      return {
        id: m.id,
        title: m.title,
        venue: m.venue,
        status: card?.result ? 'live (game complete, next game starting)' : 'live',
        teams: m.teams.map((t) => ({ name: t.name, short: t.short })),
        oversPerInnings: m.overs_per_innings,
        game: card?.game ?? 1,
        latestSeq: card?.current?.lastSeq ?? 0,
        score: cur ? { battingTeam: cur.battingTeam, runs: cur.runs, wickets: cur.wickets, overs: cur.overs, runRate: cur.runRate } : null,
      };
    }));
    res.json({ matches });
  });

  const loadMatch = async (req, res, next) => {
    const match = await store.getMatch(req.params.id);
    if (!match) return res.status(404).json({ error: 'Match not found' });
    req.match = match;
    return next();
  };

  app.get('/api/matches/:id', loadMatch, async (req, res) => {
    const m = req.match;
    const entry = await live.get(m.id);
    const card = await live.card(m.id);
    const window = await live.predictionWindow(m.id);
    res.json({
      match: {
        id: m.id, title: m.title, venue: m.venue, teams: m.teams, oversPerInnings: m.overs_per_innings,
      },
      game: entry.game,
      gameStartSeq: entry.balls[0]?.seq ?? null,
      latestSeq: entry.balls.at(-1)?.seq ?? 0,
      scorecard: card,
      predictionWindow: window,
      viewers: hub ? hub.connections(m.id) : 0,
    });
  });

  app.get('/api/matches/:id/scorecard', loadMatch, async (req, res) => {
    res.json({ scorecard: await live.card(req.params.id) });
  });

  app.get('/api/matches/:id/balls', loadMatch, async (req, res) => {
    const since = req.query.since === undefined || req.query.since === '' ? 0 : Number(req.query.since);
    if (!Number.isInteger(since) || since < 0) return res.status(400).json({ error: 'since must be a non-negative integer' });
    const limit = req.query.limit ? Math.min(5000, Math.max(1, Number.parseInt(req.query.limit, 10) || 0)) : null;
    const balls = await store.ballsSince(req.params.id, since, limit);
    return res.json({ balls });
  });

  app.get('/api/matches/:id/summaries', loadMatch, async (req, res) => {
    const game = req.query.game ? Number(req.query.game) : null;
    res.json({ summaries: await store.summaries(req.params.id, game) });
  });

  // ---- predictions ----------------------------------------------------------
  app.post('/api/matches/:id/predictions', loadMatch, auth.requireAuth, async (req, res) => {
    const body = parse(predictionSchema, req.body);
    const window = await live.predictionWindow(req.params.id);
    if (body.over >= req.match.overs_per_innings) {
      return res.status(400).json({ error: `over must be between 0 and ${req.match.overs_per_innings - 1}` });
    }
    const lockedInnings = body.innings < window.innings;
    const lockedOver = body.innings === window.innings && body.over < window.openFrom;
    if (lockedInnings || lockedOver) {
      return res.status(409).json({ error: 'Predictions for this over are locked: it has already started', predictionWindow: window });
    }
    const r = await predictions.place({
      matchId: req.params.id, userId: req.user.id, game: window.game, innings: body.innings, over: body.over, bucket: body.bucket,
    });
    if (r.error === 'duplicate') return res.status(409).json({ error: 'You already predicted this over' });
    if (r.error === 'locked') return res.status(409).json({ error: 'Predictions for this over are locked: it has already started' });
    return res.status(201).json({ prediction: r.prediction });
  });

  app.get('/api/matches/:id/predictions/me', loadMatch, auth.requireAuth, async (req, res) => {
    res.json({ predictions: await predictions.mine(req.params.id, req.user.id) });
  });

  app.get('/api/matches/:id/leaderboard', loadMatch, async (req, res) => {
    res.json({ leaderboard: await predictions.leaderboard(req.params.id, 50) });
  });

  // ---- chat ---------------------------------------------------------------
  app.get('/api/matches/:id/chat', loadMatch, async (req, res) => {
    const { rows } = await ctx.db.query(
      'SELECT id, user_id, user_name, text, created_at FROM chat_messages WHERE match_id = $1 ORDER BY id DESC LIMIT 50',
      [req.params.id],
    );
    res.json({ messages: rows.reverse().map(chatOut(req.params.id)) });
  });

  app.post('/api/matches/:id/chat', loadMatch, auth.requireAuth, async (req, res) => {
    const limit = await chatLimiter.hit(`${req.params.id}:${req.user.id}`);
    if (!limit.allowed) {
      chatTotal?.inc({ result: 'rate_limited' });
      res.setHeader('Retry-After', Math.ceil(limit.retryAfterMs / 1000));
      return res.status(429).json({ error: `Slow down: max ${cfg.chatLimit} messages per ${cfg.chatWindowMs / 1000} seconds` });
    }
    const { text } = parse(chatSchema, req.body);
    const verdict = await moderate(text);
    if (!verdict.allowed) {
      chatTotal?.inc({ result: 'blocked' });
      return res.status(422).json({ error: 'Message blocked by moderation', reason: verdict.reason });
    }
    const { rows } = await ctx.db.query(
      'INSERT INTO chat_messages (match_id, user_id, user_name, text) VALUES ($1, $2, $3, $4) RETURNING id, user_id, user_name, text, created_at',
      [req.params.id, req.user.id, req.user.name, text],
    );
    const message = chatOut(req.params.id)(rows[0]);
    bus.publish({ ...message, type: 'chat' });
    chatTotal?.inc({ result: 'posted' });
    return res.status(201).json({ message });
  });

  // ---- ask the match ------------------------------------------------------------
  app.post('/api/matches/:id/ask', loadMatch, auth.optionalAuth, async (req, res) => {
    const limit = await askLimiter.hit(req.user ? `u${req.user.id}` : req.ip);
    if (!limit.allowed) return res.status(429).json({ error: 'Too many questions, try again in a minute' });
    const { question } = parse(askSchema, req.body);
    const card = await live.card(req.params.id);
    const roster = req.match.teams.flatMap((t) => t.players);
    const result = await ask({ question, card, roster });
    askTotal?.inc({ source: result.source, refused: Boolean(result.refused) });
    return res.json(result);
  });

  // ---- admin: simulator control -----------------------------------------------------
  app.post('/api/matches/:id/simulate', loadMatch, auth.requireAuth, auth.requireRole('admin'), async (req, res) => {
    const engine = engines[req.params.id];
    if (!engine) return res.status(409).json({ error: 'No simulator is attached to this match on this instance' });
    const body = parse(simulateSchema, req.body);
    let ball = null;
    switch (body.action) {
      case 'pause': engine.pause(); break;
      case 'resume': engine.resume(); break;
      case 'speed':
        if (!body.intervalMs) return res.status(400).json({ error: 'intervalMs is required for speed' });
        engine.setInterval(body.intervalMs);
        break;
      case 'new_game': ball = await engine.newGame(); break;
      case 'inject':
        if (!body.outcome) return res.status(400).json({ error: 'outcome is required for inject' });
        ball = await engine.tick({ ...body.outcome, runs: body.outcome.runs ?? 0, fielderIdx: 3 });
        break;
      case 'step': ball = await engine.tick(); break;
      default: break;
    }
    return res.json({ ok: true, action: body.action, ball, status: engine.status() });
  });

  // ---- push (bonus) -----------------------------------------------------------
  app.get('/api/push/public-key', (_req, res) => {
    if (!push) return res.status(503).json({ error: 'Push is not configured' });
    return res.json({ publicKey: push.publicKey });
  });
  app.post('/api/matches/:id/push/subscribe', loadMatch, auth.optionalAuth, async (req, res) => {
    const sub = req.body?.subscription;
    if (!push) return res.status(503).json({ error: 'Push is not configured' });
    if (!sub || typeof sub.endpoint !== 'string' || !/^https:\/\//.test(sub.endpoint) || !sub.keys) {
      return res.status(400).json({ error: 'Invalid push subscription' });
    }
    await push.subscribe({ matchId: req.params.id, userId: req.user?.id, subscription: sub });
    return res.status(201).json({ ok: true });
  });
  app.post('/api/push/unsubscribe', async (req, res) => {
    if (push && req.body?.endpoint) await push.unsubscribe(req.body.endpoint);
    res.json({ ok: true });
  });

  app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found' }));

  // ---- client (production build) ----------------------------------------------------
  if (cfg.clientDist && fs.existsSync(cfg.clientDist)) {
    app.use(express.static(cfg.clientDist, { index: false, maxAge: '1h' }));
    app.get(/^(?!\/api|\/ws).*/, (_req, res) => {
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(path.join(cfg.clientDist, 'index.html'));
    });
  }

  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => {
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON body' });
    if (err.status && err.status < 500) return res.status(err.status).json({ error: err.message });
    log.error?.(err);
    return res.status(500).json({ error: 'Something went wrong' });
  });

  return app;
}

function chatOut(matchId) {
  return (r) => ({
    id: r.id, matchId, user: { id: r.user_id, name: r.user_name }, text: r.text, ts: new Date(r.created_at).getTime(),
  });
}
