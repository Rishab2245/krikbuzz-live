import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bootTestServer, openSocket, signupFan } from './helpers.js';

let t;
beforeAll(async () => { t = await bootTestServer(); });
afterAll(async () => { await t.close(); });

const value = (text, line) => Number(text.split('\n').find((l) => l.startsWith(line))?.split(' ').pop());

describe('GET /api/metrics', () => {
  it('exposes Prometheus counters for fan-out, chat and ask', async () => {
    const ws = await openSocket(t.wsUrl('matchId=demo'));
    const fan = await signupFan(t.api);
    await t.engine.tick();
    await t.api().post('/api/matches/demo/chat').set('Authorization', `Bearer ${fan.token}`).send({ text: 'great over' });
    await t.api().post('/api/matches/demo/chat').set('Authorization', `Bearer ${fan.token}`).send({ text: 'you are an idiot' });
    await t.api().post('/api/matches/demo/ask').send({ question: 'what is the score?' });
    await new Promise((r) => setTimeout(r, 50));

    const res = await t.api().get('/api/metrics');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/text\/plain/);
    const m = res.text;
    expect(value(m, 'krikbuzz_ws_connections')).toBe(1);
    expect(value(m, 'krikbuzz_ball_fanout_seconds_count')).toBeGreaterThanOrEqual(1);
    expect(value(m, 'krikbuzz_ws_messages_sent_total')).toBeGreaterThanOrEqual(1);
    expect(value(m, 'krikbuzz_chat_messages_total{result="posted"}')).toBe(1);
    expect(value(m, 'krikbuzz_chat_messages_total{result="blocked"}')).toBe(1);
    expect(m).toMatch(/krikbuzz_ask_total\{refused="false",source="data"\} 1/);
    ws.close();
  });
});
