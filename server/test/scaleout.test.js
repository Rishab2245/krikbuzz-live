import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import RedisMock from 'ioredis-mock';
import request from 'supertest';
import { createDb } from '../src/db/index.js';
import { createPush } from '../src/push.js';
import { startServer } from '../src/server.js';
import { openSocket, quietLog } from './helpers.js';

// G1: two hub instances behind a load balancer, sharing Postgres and Redis pub/sub.
// Uses an in-process Redis mock; CI repeats this against real Redis and
// Postgres with two server processes (scripts/scaleout-check.js).
let db; let a; let b;

const boot = (instanceId) => startServer(
  {
    port: 0, simulator: false, jwtSecret: 'test-secret', oversPerInnings: 5,
    redisUrl: 'redis://mock:6379', instanceId, llmBaseUrl: '', llmModel: '',
  },
  { db, Redis: RedisMock, llm: null, log: quietLog },
);

beforeAll(async () => {
  db = await createDb({ pgliteDir: 'memory', databaseUrl: '' });
  a = await boot('instance-a');
  b = await boot('instance-b');
});
afterAll(async () => {
  await a.close();
  await b.close();
  await db.close();
});

const ws = (app, q) => `ws://127.0.0.1:${app.port}/ws?${q}`;

describe('two instances over redis pub/sub', () => {
  it('instances starting together on an empty database agree on the web push keys', async () => {
    const fresh = await createDb({ pgliteDir: 'memory', databaseUrl: '' });
    const cfg = { vapidPublicKey: '', vapidPrivateKey: '', vapidSubject: 'mailto:admin@krikbuzz.test' };
    const [one, two] = await Promise.all([createPush({ cfg, db: fresh }), createPush({ cfg, db: fresh })]);
    expect(one.publicKey).toBe(two.publicKey);
    await fresh.close();
  });

  it('only one instance holds the simulator lock', async () => {
    expect(await a.ctx.bus.acquireLock('krikbuzz:sim:demo', 'instance-a', 10_000)).toBe(true);
    expect(await b.ctx.bus.acquireLock('krikbuzz:sim:demo', 'instance-b', 10_000)).toBe(false);
    expect(await a.ctx.bus.acquireLock('krikbuzz:sim:demo', 'instance-a', 10_000)).toBe(true); // renew
  });

  it('a ball produced on instance A reaches fans connected to instance B', async () => {
    const onA = await openSocket(ws(a, 'matchId=demo'));
    const onB = await openSocket(ws(b, 'matchId=demo'));
    await Promise.all([onA, onB].map((s) => s.waitFor((m) => m.some((x) => x.type === 'hello'))));
    const ball = await a.ctx.engines.demo.tick();
    await onB.waitFor(() => onB.balls().some((x) => x.seq === ball.seq));
    await onA.waitFor(() => onA.balls().some((x) => x.seq === ball.seq));
    onA.close();
    onB.close();
  });

  it('a fan reconnecting to the other instance still gets every missed ball', async () => {
    const first = await openSocket(ws(a, 'matchId=demo&since=0'));
    const t1 = await a.ctx.engines.demo.tick();
    await first.waitFor(() => first.balls().some((x) => x.seq === t1.seq));
    const last = first.balls().at(-1).seq;
    first.close();
    for (let i = 0; i < 4; i += 1) await a.ctx.engines.demo.tick();
    const again = await openSocket(ws(b, `matchId=demo&since=${last}`));
    const t2 = await a.ctx.engines.demo.tick();
    await again.waitFor(() => again.balls().some((x) => x.seq === t2.seq));
    expect(again.balls().map((x) => x.seq)).toEqual([last + 1, last + 2, last + 3, last + 4, last + 5]);
    again.close();
  });

  it('chat posted on B is delivered to sockets on A, and the rate limit is shared', async () => {
    const signup = await request(a.server).post('/api/auth/signup').send({ email: 'multi@test.dev', password: 'secret123', name: 'Multi' });
    const tok = { Authorization: `Bearer ${signup.body.token}` };
    const onA = await openSocket(ws(a, 'matchId=demo'));
    await onA.waitFor((m) => m.some((x) => x.type === 'hello'));
    await request(b.server).post('/api/matches/demo/chat').set(tok).send({ text: 'hello from B' });
    await onA.waitFor((m) => m.some((x) => x.type === 'chat' && x.text === 'hello from B'));
    onA.close();

    const statuses = [];
    for (let i = 0; i < 6; i += 1) {
      const app = i % 2 ? a : b; // alternate instances
      statuses.push((await request(app.server).post('/api/matches/demo/chat').set(tok).send({ text: `m${i}` })).status);
    }
    // 1 already sent above + 4 more allowed, then limited, regardless of instance
    expect(statuses.filter((s) => s === 201)).toHaveLength(4);
    expect(statuses.filter((s) => s === 429)).toHaveLength(2);
  });
});
