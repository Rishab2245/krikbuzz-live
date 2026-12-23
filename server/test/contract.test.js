import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createAuth } from '../src/auth.js';
import { bootTestServer, signupFan, loginAdmin } from './helpers.js';

// Exercises the exact contract from the brief against a real server (embedded Postgres).
let t;
beforeAll(async () => { t = await bootTestServer(); });
afterAll(async () => { await t.close(); });

describe('GET /api/health', () => {
  it('returns { status: "ok" }', async () => {
    const res = await t.api().get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok' });
  });
});

describe('auth', () => {
  const email = 'rohit.fan@test.dev';

  it('signs up a fan and returns a token + user', async () => {
    const res = await t.api().post('/api/auth/signup').send({ email, password: 'secret123', name: 'Rohit' });
    expect(res.status).toBe(201);
    expect(res.body.token).toEqual(expect.any(String));
    expect(res.body.user).toMatchObject({ email, name: 'Rohit', role: 'fan' });
    expect(res.body.user.password_hash).toBeUndefined();
  });

  it('ignores a role sent by the client (everyone signs up as fan)', async () => {
    const res = await t.api().post('/api/auth/signup').send({ email: 'sneaky@test.dev', password: 'secret123', name: 'S', role: 'admin' });
    expect(res.body.user.role).toBe('fan');
  });

  it('rejects duplicate emails, bad input and wrong passwords', async () => {
    expect((await t.api().post('/api/auth/signup').send({ email, password: 'secret123', name: 'R' })).status).toBe(409);
    expect((await t.api().post('/api/auth/signup').send({ email: 'nope', password: '1', name: '' })).status).toBe(400);
    expect((await t.api().post('/api/auth/login').send({ email, password: 'wrong-pass' })).status).toBe(401);
  });

  it('logs in and the bearer token works', async () => {
    const res = await t.api().post('/api/auth/login').send({ email: email.toUpperCase(), password: 'secret123' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ token: expect.any(String), user: { email } });
    const me = await t.api().get('/api/auth/me').set('Authorization', `Bearer ${res.body.token}`);
    expect(me.body.user.email).toBe(email);
    expect((await t.api().get('/api/auth/me').set('Authorization', 'Bearer garbage')).status).toBe(401);
  });
});

describe('demo fan login', () => {
  const login = () => t.api().post('/api/auth/login').send({ email: 'fan@krikbuzz.test', password: 'Fan@12345' });

  it('is seeded at startup as a plain fan', async () => {
    const res = await login();
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ token: expect.any(String), user: { email: 'fan@krikbuzz.test', role: 'fan' } });
    const sim = await t.api().post('/api/matches/demo/simulate').set('Authorization', `Bearer ${res.body.token}`).send({ action: 'step' });
    expect(sim.status).toBe(403);
  });

  it('can be seeded again on restart without a duplicate, and never touches an admin', async () => {
    await t.ctx.auth.ensureDemoFan();
    expect((await login()).status).toBe(200);
    const clash = createAuth({ db: t.ctx.db, cfg: { ...t.cfg, demoFanEmail: t.cfg.adminEmail } });
    await clash.ensureDemoFan();
    const admin = await t.api().post('/api/auth/login').send({ email: t.cfg.adminEmail, password: t.cfg.adminPassword });
    expect(admin.status).toBe(200);
    expect(admin.body.user.role).toBe('admin');
  });
});

describe('matches and balls', () => {
  it('lists the always-live demo match', async () => {
    const res = await t.api().get('/api/matches');
    expect(res.status).toBe(200);
    expect(res.body.matches.map((m) => m.id)).toContain('demo');
  });

  it('returns every ball after `since`, in seq order', async () => {
    for (let i = 0; i < 8; i += 1) await t.engine.tick();
    const all = (await t.api().get('/api/matches/demo/balls?since=0')).body.balls;
    expect(all.length).toBeGreaterThanOrEqual(8);
    all.forEach((b, i) => {
      expect(b.type).toBe('ball');
      expect(b.seq).toBe(i + 1);
    });
    const since5 = (await t.api().get('/api/matches/demo/balls?since=5')).body.balls;
    expect(since5[0].seq).toBe(6);
    expect(since5.length).toBe(all.length - 5);
    expect((await t.api().get('/api/matches/demo/balls?since=-1')).status).toBe(400);
    expect((await t.api().get('/api/matches/nope/balls?since=0')).status).toBe(404);
  });

  it('serves a scorecard that agrees with the balls', async () => {
    const res = await t.api().get('/api/matches/demo');
    const balls = (await t.api().get(`/api/matches/demo/balls?since=${res.body.gameStartSeq - 1}`)).body.balls;
    const inn = res.body.scorecard.innings.at(-1);
    const mine = balls.filter((b) => b.innings === inn.innings);
    expect(inn.runs).toBe(mine.reduce((s, b) => s + b.total, 0));
    expect(inn.legalBalls).toBe(mine.filter((b) => b.legal).length);
  });
});

describe('admin only simulate', () => {
  it('401 without a token, 403 for fans, 200 for admins', async () => {
    expect((await t.api().post('/api/matches/demo/simulate').send({ action: 'step' })).status).toBe(401);
    const fan = await signupFan(t.api);
    expect((await t.api().post('/api/matches/demo/simulate').set('Authorization', `Bearer ${fan.token}`).send({ action: 'step' })).status).toBe(403);
    const admin = await loginAdmin(t.api);
    const res = await t.api().post('/api/matches/demo/simulate').set('Authorization', `Bearer ${admin}`).send({ action: 'step' });
    expect(res.status).toBe(200);
    expect(res.body.ball.type).toBe('ball');
  });

  it('only accepts speeds from 300 to 2900 ms', async () => {
    const admin = await loginAdmin(t.api);
    const speed = (intervalMs) => t.api().post('/api/matches/demo/simulate').set('Authorization', `Bearer ${admin}`)
      .send({ action: 'speed', intervalMs });
    for (const bad of [undefined, 0, 299, 2901, 3000, 60_000]) expect((await speed(bad)).status).toBe(400);
    for (const ok of [300, 2900]) {
      const res = await speed(ok);
      expect(res.status).toBe(200);
      expect(res.body.status.intervalMs).toBe(ok);
    }
    t.engine.stop();
  });

  it('lets an admin inject a specific delivery', async () => {
    const admin = await loginAdmin(t.api);
    const res = await t.api().post('/api/matches/demo/simulate').set('Authorization', `Bearer ${admin}`)
      .send({ action: 'inject', outcome: { kind: 'run', runs: 6 } });
    expect(res.body.ball.runs).toBe(6);
  });
});

describe('ask', () => {
  it('answers from stored data and returns { answer }', async () => {
    const res = await t.api().post('/api/matches/demo/ask').send({ question: 'who is the top scorer?' });
    expect(res.status).toBe(200);
    expect(res.body.answer).toEqual(expect.any(String));
    const card = (await t.api().get('/api/matches/demo/scorecard')).body.scorecard;
    const all = card.innings.flatMap((i) => i.batters);
    const max = Math.max(...all.map((b) => b.runs));
    expect(all.filter((b) => b.runs === max).some((b) => res.body.answer.includes(b.name))).toBe(true);
  });

  it('refuses what the data cannot answer', async () => {
    const res = await t.api().post('/api/matches/demo/ask').send({ question: "what is Rao's IPL career average?" });
    expect(res.body.refused).toBe(true);
  });

  it('validates the question', async () => {
    expect((await t.api().post('/api/matches/demo/ask').send({})).status).toBe(400);
  });
});
