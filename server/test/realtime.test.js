import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { bootTestServer, openSocket, signupFan } from './helpers.js';

let t;
beforeAll(async () => { t = await bootTestServer({ oversPerInnings: 5 }); });
afterAll(async () => { await t.close(); });

const seqs = (sock) => sock.balls().map((b) => b.seq);
const isIncreasingByOne = (arr) => arr.every((s, i) => i === 0 || s === arr[i - 1] + 1);

describe('websocket hub', () => {
  it('rejects unknown matches and bad since values', async () => {
    await expect(openSocket(t.wsUrl('matchId=nope'))).rejects.toThrow();
    await expect(openSocket(t.wsUrl('matchId=demo&since=abc'))).rejects.toThrow();
  });

  it('pushes each new ball to every connected fan', async () => {
    const socks = await Promise.all(Array.from({ length: 20 }, () => openSocket(t.wsUrl('matchId=demo'))));
    await Promise.all(socks.map((s) => s.waitFor((m) => m.some((x) => x.type === 'hello'))));
    const ball = await t.engine.tick();
    await Promise.all(socks.map((s) => s.waitFor(() => s.balls().some((b) => b.seq === ball.seq))));
    for (const s of socks) {
      const got = s.balls().find((b) => b.seq === ball.seq);
      expect(got.type).toBe('ball');
      expect(got._receivedAt - ball.ts).toBeLessThan(1000);
      s.close();
    }
  });

  it('replays every missed ball in order before live balls on reconnect', async () => {
    // fan watches a few balls
    const first = await openSocket(t.wsUrl('matchId=demo&since=0'));
    for (let i = 0; i < 3; i += 1) await t.engine.tick();
    const latest = (await t.api().get('/api/matches/demo/balls?since=0')).body.balls.at(-1).seq;
    await first.waitFor(() => first.balls().some((b) => b.seq === latest));
    const lastSeen = first.balls().at(-1).seq;
    first.close();

    // ...loses network while 6 more balls are bowled
    for (let i = 0; i < 6; i += 1) await t.engine.tick();

    // ...reconnects with its last seq while balls keep coming
    const again = await openSocket(t.wsUrl(`matchId=demo&since=${lastSeen}`));
    const live = [t.engine.tick(), t.engine.tick()];
    await Promise.all(live);
    const target = (await t.api().get('/api/matches/demo/balls?since=0')).body.balls.at(-1).seq;
    await again.waitFor(() => again.balls().some((b) => b.seq === target));

    const got = seqs(again);
    expect(got[0]).toBe(lastSeen + 1);
    expect(got.at(-1)).toBe(target);
    expect(isIncreasingByOne(got)).toBe(true); // no gaps, no duplicates, in order
    expect(again.messages.some((m) => m.type === 'replay_done')).toBe(true);
    again.close();
  });

  it('serves big gaps from the database', async () => {
    const sock = await openSocket(t.wsUrl('matchId=demo&since=0'));
    const latest = (await t.api().get('/api/matches/demo/balls?since=0')).body.balls.at(-1).seq;
    await sock.waitFor(() => sock.balls().some((b) => b.seq === latest));
    expect(seqs(sock)).toEqual(Array.from({ length: latest }, (_, i) => i + 1));
    sock.close();
  });

  it('never drops or duplicates balls when they arrive during the replay', async () => {
    const before = (await t.api().get('/api/matches/demo/balls?since=0')).body.balls.at(-1).seq;
    const runs = [];
    for (let k = 0; k < 5; k += 1) {
      const pending = openSocket(t.wsUrl(`matchId=demo&since=${Math.max(0, before - 10)}`));
      const tick = t.engine.tick(); // races with the replay query
      const [sock] = await Promise.all([pending, tick]);
      runs.push(sock);
    }
    await t.engine.tick();
    const last = (await t.api().get('/api/matches/demo/balls?since=0')).body.balls.at(-1).seq;
    for (const sock of runs) {
      await sock.waitFor(() => sock.balls().some((b) => b.seq === last));
      expect(isIncreasingByOne(seqs(sock))).toBe(true);
      sock.close();
    }
  });

  it('streams commentary and chat as separate events', async () => {
    const sock = await openSocket(t.wsUrl('matchId=demo'));
    await sock.waitFor((m) => m.some((x) => x.type === 'hello'));
    const ball = await t.engine.tick();
    await sock.waitFor((m) => m.some((x) => x.type === 'commentary' && x.seq === ball.seq));
    // the ball itself went out before its commentary
    const iBall = sock.messages.findIndex((m) => m.type === 'ball' && m.seq === ball.seq);
    const iComm = sock.messages.findIndex((m) => m.type === 'commentary' && m.seq === ball.seq);
    expect(iBall).toBeLessThan(iComm);

    const fan = await signupFan(t.api, 'Live');
    await t.api().post('/api/matches/demo/chat').set('Authorization', `Bearer ${fan.token}`).send({ text: 'Live chat works' });
    await sock.waitFor((m) => m.some((x) => x.type === 'chat' && x.text === 'Live chat works'));
    sock.close();
  });
});
