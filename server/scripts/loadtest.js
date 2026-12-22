#!/usr/bin/env node
/**
 * Realtime check, same shape as the evaluator's test:
 *   N clients connect to /ws?matchId=demo, every ball must reach every client within 1s.
 *   Halfway through, a third of the clients drop and reconnect with ?since=<lastSeq>;
 *   they must receive every missed ball, in order, with no gaps or duplicates.
 *
 * usage: node scripts/loadtest.js [baseUrl] [clients] [seconds]
 *   node scripts/loadtest.js http://localhost:4000 50 30
 *   node scripts/loadtest.js https://krikbuzz-live.onrender.com 50 45
 *
 * Latency is measured as (client receive time - server ball.ts), corrected for clock skew
 * with an NTP-style ping/pong against the server's clock.
 */
import WebSocket from 'ws';

const base = (process.argv[2] || 'http://localhost:4000').replace(/\/$/, '');
const N = Number(process.argv[3] || 50);
const SECONDS = Number(process.argv[4] || 30);
const wsBase = base.replace(/^http/, 'ws');

function connect(id, since) {
  return new Promise((resolve, reject) => {
    const url = `${wsBase}/ws?matchId=demo${since != null ? `&since=${since}` : ''}`;
    const ws = new WebSocket(url);
    const c = { id, ws, seqs: [], latencies: [], offset: 0, rtt: Infinity, dupes: 0 };
    ws.on('open', () => {
      // estimate clock offset a few times, keep the sample with the best rtt
      for (let i = 0; i < 3; i += 1) setTimeout(() => ws.readyState === 1 && ws.send(JSON.stringify({ type: 'ping', t: Date.now() })), i * 150);
      resolve(c);
    });
    ws.on('message', (raw) => {
      const now = Date.now();
      const m = JSON.parse(raw.toString());
      if (m.type === 'pong') {
        const rtt = now - m.t;
        if (rtt < c.rtt) {
          c.rtt = rtt;
          c.offset = m.serverTime + rtt / 2 - now; // server clock - client clock
        }
      }
      if (m.type === 'ball') {
        if (c.seqs.includes(m.seq)) c.dupes += 1;
        c.seqs.push(m.seq);
        if (!m.replay) c.latencies.push({ seq: m.seq, ms: now + c.offset - m.ts });
      }
    });
    ws.on('error', reject);
  });
}

const pct = (arr, p) => {
  if (!arr.length) return NaN;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
};

async function main() {
  console.log(`connecting ${N} clients to ${wsBase}/ws?matchId=demo for ${SECONDS}s ...`);
  const clients = await Promise.all(Array.from({ length: N }, (_, i) => connect(i, null)));
  console.log('all connected');

  const reconnectIdx = clients.map((_, i) => i).filter((i) => i % 3 === 0);
  const reconnected = [];

  setTimeout(async () => {
    // drop a third of the fans, wait a few balls, reconnect with their last seq
    const dropped = reconnectIdx.map((i) => clients[i]);
    dropped.forEach((c) => c.ws.terminate());
    console.log(`dropped ${dropped.length} clients, reconnecting in 7s with ?since=<lastSeq>`);
    await new Promise((r) => setTimeout(r, 7000));
    for (const c of dropped) {
      const lastSeq = c.seqs.at(-1) ?? 0;
      const nc = await connect(c.id, lastSeq);
      nc.before = c.seqs.slice();
      nc.resumeFrom = lastSeq;
      reconnected.push(nc);
    }
  }, (SECONDS * 1000) / 3);

  await new Promise((r) => setTimeout(r, SECONDS * 1000));

  const steady = clients.filter((_, i) => !reconnectIdx.includes(i));
  const live = [...steady, ...reconnected];
  const all = live.flatMap((c) => c.latencies.map((l) => l.ms));
  const bySeq = new Map();
  for (const c of live) for (const l of c.latencies) {
    if (!bySeq.has(l.seq)) bySeq.set(l.seq, 0);
    bySeq.set(l.seq, bySeq.get(l.seq) + 1);
  }

  // every steady client should have seen the same contiguous run of balls
  const problems = [];
  for (const c of steady) {
    for (let i = 1; i < c.seqs.length; i += 1) if (c.seqs[i] !== c.seqs[i - 1] + 1) problems.push(`client ${c.id}: gap ${c.seqs[i - 1]} -> ${c.seqs[i]}`);
    if (c.dupes) problems.push(`client ${c.id}: ${c.dupes} duplicate balls`);
  }
  for (const c of reconnected) {
    if (c.seqs[0] !== c.resumeFrom + 1) problems.push(`reconnected ${c.id}: first ball ${c.seqs[0]}, expected ${c.resumeFrom + 1}`);
    for (let i = 1; i < c.seqs.length; i += 1) if (c.seqs[i] !== c.seqs[i - 1] + 1) problems.push(`reconnected ${c.id}: gap ${c.seqs[i - 1]} -> ${c.seqs[i]}`);
    if (c.dupes) problems.push(`reconnected ${c.id}: ${c.dupes} duplicates`);
  }

  const over1s = all.filter((ms) => ms > 1000).length;
  const maxSeq = Math.max(...steady.map((c) => c.seqs.at(-1) ?? 0));
  const allGotLast = steady.every((c) => c.seqs.at(-1) === maxSeq) && reconnected.every((c) => c.seqs.at(-1) === maxSeq);

  console.log('\n--- results ---');
  console.log(`clients: ${N} (${reconnected.length} reconnected mid-test)`);
  console.log(`live balls observed: ${bySeq.size}, deliveries measured: ${all.length}`);
  console.log(`latency ms  p50=${pct(all, 50).toFixed(0)}  p95=${pct(all, 95).toFixed(0)}  p99=${pct(all, 99).toFixed(0)}  max=${Math.max(...all).toFixed(0)}`);
  console.log(`deliveries over 1000ms: ${over1s}`);
  console.log(`reconnect replay: ${reconnected.map((c) => `#${c.id} resumed after ${c.resumeFrom}, got ${c.seqs.length} balls`).slice(0, 4).join('; ')}${reconnected.length > 4 ? ' ...' : ''}`);
  console.log(`every client ended on the same latest seq (${maxSeq}): ${allGotLast}`);
  console.log(problems.length ? `PROBLEMS:\n  ${problems.slice(0, 20).join('\n  ')}` : 'ordering: no gaps, no duplicates');
  const pass = !problems.length && over1s === 0 && allGotLast && all.length > 0;
  console.log(pass ? '\nPASS' : '\nFAIL');
  [...clients, ...reconnected].forEach((c) => c.ws.terminate());
  process.exit(pass ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
