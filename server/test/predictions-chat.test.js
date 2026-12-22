import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { bootTestServer, signupFan } from './helpers.js';

let t;
beforeAll(async () => {
  // fake LLM moderator: blocks anything containing "idiot", allows the rest
  const llm = {
    async chat() { throw new Error('unused'); },
    async json(messages) {
      const text = messages.at(-1).content;
      return /idiot/i.test(text) ? { allowed: false, reason: 'insult' } : { allowed: true };
    },
  };
  t = await bootTestServer({ oversPerInnings: 3 }, { llm });
});
afterAll(async () => { await t.close(); });

const auth = (tok) => ({ Authorization: `Bearer ${tok}` });
const runs = (n) => ({ kind: 'run', runs: n });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

describe('predictions', () => {
  let a; let b; let c;
  beforeAll(async () => {
    a = await signupFan(t.api, 'Asha');
    b = await signupFan(t.api, 'Bilal');
    c = await signupFan(t.api, 'Chetan');
  });

  it('requires auth and validates the bucket', async () => {
    expect((await t.api().post('/api/matches/demo/predictions').send({ innings: 1, over: 0, bucket: '6-10' })).status).toBe(401);
    expect((await t.api().post('/api/matches/demo/predictions').set(auth(a.token)).send({ innings: 1, over: 0, bucket: '7' })).status).toBe(400);
    expect((await t.api().post('/api/matches/demo/predictions').set(auth(a.token)).send({ innings: 1, over: 9, bucket: '0-5' })).status).toBe(400);
  });

  it('accepts one prediction per fan per over before it starts', async () => {
    const res = await t.api().post('/api/matches/demo/predictions').set(auth(a.token)).send({ innings: 1, over: 0, bucket: '6-10' });
    expect(res.status).toBe(201);
    expect(res.body.prediction).toMatchObject({ innings: 1, over: 0, bucket: '6-10', status: 'open' });
    const dup = await t.api().post('/api/matches/demo/predictions').set(auth(a.token)).send({ innings: 1, over: 0, bucket: '0-5' });
    expect(dup.status).toBe(409);
    await t.api().post('/api/matches/demo/predictions').set(auth(b.token)).send({ innings: 1, over: 0, bucket: '0-5' });
    await t.api().post('/api/matches/demo/predictions').set(auth(c.token)).send({ innings: 1, over: 0, bucket: '11+' });
  });

  it('handles a burst of double submissions without creating duplicates', async () => {
    const fan = await signupFan(t.api, 'Burst');
    const results = await Promise.all(Array.from({ length: 5 }, () => t.api().post('/api/matches/demo/predictions')
      .set(auth(fan.token)).send({ innings: 1, over: 1, bucket: '0-5' })));
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(results.filter((r) => r.status === 409)).toHaveLength(4);
  });

  it('locks the over as soon as its first ball is bowled', async () => {
    await t.engine.tick(runs(4));
    const late = await t.api().post('/api/matches/demo/predictions').set(auth(b.token)).send({ innings: 1, over: 0, bucket: '6-10' });
    expect(late.status).toBe(409);
    expect(late.body.error).toMatch(/locked/);
    // the next over is still open
    const next = await t.api().post('/api/matches/demo/predictions').set(auth(b.token)).send({ innings: 1, over: 1, bucket: '6-10' });
    expect(next.status).toBe(201);
  });

  it('scores the over when it ends: 10 exact, 3 neighbouring, 0 otherwise', async () => {
    // over 0 total: 4 + 1 + 1 + 1 + 0 + 0 = 7 -> bucket 6-10
    for (const r of [1, 1, 1, 0, 0]) await t.engine.tick(runs(r));
    await sleep(150); // settlement runs off the hot path
    const lb = (await t.api().get('/api/matches/demo/leaderboard')).body.leaderboard;
    const pts = Object.fromEntries(lb.map((r) => [r.name, r.points]));
    expect(pts[a.user.name]).toBe(10); // 6-10
    expect(pts[b.user.name]).toBe(3); // 0-5 is next to 6-10
    expect(pts[c.user.name]).toBe(3); // 11+ is next to 6-10
    expect(lb[0].name).toBe(a.user.name);

    const mine = (await t.api().get('/api/matches/demo/predictions/me').set(auth(a.token))).body.predictions;
    expect(mine.find((p) => p.over === 0)).toMatchObject({ status: 'scored', points: 10, actualRuns: 7 });
  });

  it('exposes the open prediction window', async () => {
    const res = await t.api().get('/api/matches/demo');
    expect(res.body.predictionWindow).toMatchObject({ innings: 1, openFrom: 1 });
  });

  it('decides the over the moment it reaches 11 runs, before the over ends', async () => {
    // over 1 already has: Burst 0-5, Bilal 6-10. Add an 11+ pick.
    const d = await signupFan(t.api, 'Deepa');
    expect((await t.api().post('/api/matches/demo/predictions').set(auth(d.token)).send({ innings: 1, over: 1, bucket: '11+' })).status).toBe(201);
    const ws = await (await import('./helpers.js')).openSocket(t.wsUrl('matchId=demo'));
    const mineOf = async (fan) => (await t.api().get('/api/matches/demo/predictions/me').set(auth(fan.token))).body.predictions.find((p) => p.over === 1);

    await t.engine.tick(runs(6));
    await sleep(100);
    expect((await mineOf(d)).status).toBe('open'); // 6 runs: could still finish in any bucket

    await t.engine.tick(runs(6)); // 12 off 2 balls: can only end as 11+
    await sleep(150);
    expect(await mineOf(d)).toMatchObject({ status: 'scored', points: 10 });
    expect(await mineOf(b)).toMatchObject({ status: 'scored', points: 3 });
    const early = ws.messages.find((m) => m.type === 'over_result' && m.over === 1);
    expect(early).toMatchObject({ early: true, bucket: '11+', runs: 12 });

    for (const r of [1, 1, 0, 2]) await t.engine.tick(runs(r)); // rest of the over: 16 in total
    await sleep(150);
    expect(await mineOf(d)).toMatchObject({ status: 'scored', points: 10, actualRuns: 16 }); // points unchanged
    const final = ws.messages.filter((m) => m.type === 'over_result' && m.over === 1).at(-1);
    expect(final).toMatchObject({ early: false, runs: 16, bucket: '11+' });
    ws.close();
  });
});

describe('chat', () => {
  let fan;
  beforeAll(async () => { fan = await signupFan(t.api, 'Chatty'); });

  it('needs auth', async () => {
    expect((await t.api().post('/api/matches/demo/chat').send({ text: 'hi' })).status).toBe(401);
  });

  it('posts a message and lists it', async () => {
    const res = await t.api().post('/api/matches/demo/chat').set(auth(fan.token)).send({ text: 'What a six!' });
    expect(res.status).toBe(201);
    const list = (await t.api().get('/api/matches/demo/chat')).body.messages;
    expect(list.at(-1)).toMatchObject({ text: 'What a six!', user: { name: fan.user.name } });
  });

  it('blocks abuse with 422 (local filter and AI layer)', async () => {
    const other = await signupFan(t.api, 'Rude');
    const local = await t.api().post('/api/matches/demo/chat').set(auth(other.token)).send({ text: 'umpire is a ch*tiya bhenchod' });
    expect(local.status).toBe(422);
    const ai = await t.api().post('/api/matches/demo/chat').set(auth(other.token)).send({ text: 'you absolute idiot' });
    expect(ai.status).toBe(422);
    expect(ai.body.error).toMatch(/moderation/i);
  });

  it('rate limits to 5 messages per 10 seconds', async () => {
    const spammer = await signupFan(t.api, 'Spam');
    const statuses = [];
    for (let i = 0; i < 7; i += 1) {
      statuses.push((await t.api().post('/api/matches/demo/chat').set(auth(spammer.token)).send({ text: `msg ${i}` })).status);
    }
    expect(statuses.slice(0, 5)).toEqual([201, 201, 201, 201, 201]);
    expect(statuses.slice(5)).toEqual([429, 429]);
  });
});
