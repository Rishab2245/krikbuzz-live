#!/usr/bin/env node
/**
 * G1 check: two real server processes sharing one Postgres and one Redis must behave like
 * a single service. CI runs it against service containers (see .github/workflows/ci.yml).
 *
 * usage: node scripts/scaleout-check.js [urlA] [urlB] [clientsPerInstance]
 *   node scripts/scaleout-check.js http://localhost:4001 http://localhost:4002 10
 *
 * Run it on the same machine as the servers: latency compares Date.now() with ball.ts.
 * Takes about 20 seconds. Exits 1 with the reason on the first failed check.
 */
import WebSocket from 'ws';

const A = (process.argv[2] || 'http://localhost:4001').replace(/\/$/, '');
const B = (process.argv[3] || 'http://localhost:4002').replace(/\/$/, '');
const PER_INSTANCE = Number(process.argv[4] || 10);
const LIVE_BALLS = 5; // balls every client must see live
const MAX_LATENCY_MS = 1000;
const BALL_WAIT_MS = 15_000; // covers the lock ttl if a leader has to be replaced

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sockets = [];

function check(ok, message) {
  if (!ok) throw new Error(message);
}
const pass = (message) => console.log(`ok    ${message}`);

async function until(what, fn, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let lastError = '';
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (err) {
      lastError = ` (${err.cause?.code || err.message})`;
    }
    await sleep(100);
  }
  throw new Error(`timed out after ${timeoutMs / 1000}s waiting for ${what}${lastError}`);
}

async function call(base, path, { token, body } = {}) {
  const res = await fetch(`${base}${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(5000),
  });
  return { status: res.status, body: await res.json() };
}

/** Opens a socket and records every ball, plus any other event the checks look at. */
function connect(base, name, since = null) {
  return new Promise((resolve, reject) => {
    const query = since === null ? '' : `&since=${since}`;
    const ws = new WebSocket(`${base.replace(/^http/, 'ws')}/ws?matchId=demo${query}`);
    const c = { name, ws, balls: [], chats: [], replayDone: false };
    ws.on('message', (raw) => {
      const now = Date.now();
      const m = JSON.parse(raw.toString());
      if (m.type === 'ball') c.balls.push({ ...m, latency: now - m.ts });
      if (m.type === 'chat') c.chats.push(m.text);
      if (m.type === 'replay_done') c.replayDone = true;
    });
    ws.on('open', () => resolve(c));
    ws.on('error', (err) => {
      reject(new Error(`${name}: ${err.message}`));
    });
    sockets.push(ws);
  });
}

const lastSeq = (c) => c.balls.at(-1)?.seq ?? 0;

function checkSequence(c) {
  for (let i = 1; i < c.balls.length; i += 1) {
    const [prev, seq] = [c.balls[i - 1].seq, c.balls[i].seq];
    check(Number.isInteger(seq), `${c.name}: seq ${seq} is not an integer`);
    check(seq > prev, `${c.name}: seq went from ${prev} to ${seq}`);
    check(seq === prev + 1, `${c.name}: gap, seq ${prev} was followed by ${seq}`);
  }
}

// what a fan sees of a ball: commentary and the replay flag depend on when it was sent
const essence = ({ latency, replay, commentary, commentarySource, ...ball }) => JSON.stringify(ball);

async function details() {
  const [a, b] = await Promise.all([A, B].map((base) => call(base, '/api/health/details')));
  return [a.body, b.body];
}
const leadersOf = (all) => all.filter((d) => d.engines.some((e) => e.matchId === 'demo' && e.leader));

async function checkHealthAndLeader() {
  await Promise.all([A, B].map((base) => until(`${base}/api/health`, async () => (await call(base, '/api/health')).body.status === 'ok', 30_000)));
  pass('both instances answer /api/health');

  const all = await details();
  check(all[0].instance !== all[1].instance, `both URLs reached the same instance (${all[0].instance})`);
  for (const d of all) {
    check(d.db === 'postgres', `${d.instance} uses ${d.db}, expected postgres`);
    check(d.bus === 'redis', `${d.instance} uses the ${d.bus} bus, expected redis`);
  }
  const [leader] = await until('an engine leader', async () => {
    const leaders = leadersOf(await details());
    return leaders.length > 0 && leaders;
  }, BALL_WAIT_MS);
  await checkOneLeader();
  pass(`one engine leader: ${leader.instance}`);
}

async function checkOneLeader() {
  const names = leadersOf(await details()).map((d) => d.instance);
  check(names.length === 1, `expected exactly one engine leader, got ${names.length} (${names.join(', ') || 'none'})`);
}

async function checkFanOut(clients) {
  await until(
    `every client to receive ${LIVE_BALLS} live balls`,
    () => clients.every((c) => c.balls.length >= LIVE_BALLS),
    BALL_WAIT_MS + LIVE_BALLS * 3000,
  );
  // compare the range every client has: they connected at slightly different moments
  const from = Math.max(...clients.map((c) => c.balls[0].seq));
  const to = Math.min(...clients.map(lastSeq));
  check(to > from, `clients have no common range of balls (${from} to ${to})`);
  const inRange = (c) => c.balls.filter((b) => b.seq >= from && b.seq <= to).map(essence);
  const expected = inRange(clients[0]);
  for (const c of clients) {
    checkSequence(c);
    const got = inRange(c);
    check(got.length === to - from + 1, `${c.name}: has ${got.length} balls between ${from} and ${to}`);
    check(got.every((ball, i) => ball === expected[i]), `${c.name}: balls differ from ${clients[0].name}`);
  }
  pass(`${clients.length} clients on two instances got identical balls ${from} to ${to}, no gaps`);
}

function checkLatency(clients) {
  const all = clients.flatMap((c) => c.balls.filter((b) => !b.replay).map((b) => ({ name: c.name, seq: b.seq, ms: b.latency })));
  const worst = all.reduce((max, d) => (d.ms > max.ms ? d : max));
  check(worst.ms < MAX_LATENCY_MS, `${worst.name}: ball ${worst.seq} took ${worst.ms} ms`);
  pass(`${all.length} live deliveries, slowest ${worst.ms} ms`);
}

async function checkAccountsAndChat(clients) {
  const id = `${Date.now()}-${process.pid}`;
  const account = { email: `scaleout-${id}@krikbuzz.test`, password: `pw-${id}` };
  const signup = await call(A, '/api/auth/signup', { body: { ...account, name: 'Scale Out' } });
  check(signup.status === 201 && signup.body.token, `signup on A returned ${signup.status}`);
  const login = await call(B, '/api/auth/login', { body: account });
  check(login.status === 200 && login.body.token, `login on B returned ${login.status}`);
  check(login.body.user.id === signup.body.user.id, 'login on B returned a different user than signup on A');
  pass('signed up on A, logged in on B');

  // each token is also used on the instance that did not issue it
  const statuses = [];
  const startedAt = Date.now();
  for (let i = 0; i < 6; i += 1) {
    const res = await call(i % 2 ? B : A, '/api/matches/demo/chat', {
      token: i < 3 ? signup.body.token : login.body.token,
      body: { text: `good over number ${i + 1} ${id}` },
    });
    statuses.push(res.status);
  }
  const took = Date.now() - startedAt;
  check(took < 10_000, `6 chat messages took ${took} ms, too slow to test the 10 s window`);
  check(statuses.join() === '201,201,201,201,201,429', `chat statuses across A and B were ${statuses.join()}, expected five 201 and then 429`);
  pass('6th chat message in 10 s got 429 with messages split across A and B');

  await until('every client to receive the 5 chat messages', () => clients.every((c) => c.chats.filter((t) => t.endsWith(id)).length === 5), 3000);
  pass('chat posted on either instance reached the clients of both');
}

async function checkReconnect() {
  const before = await connect(A, 'reconnecting fan on A');
  await until('a ball on A', () => before.balls.length >= 1, BALL_WAIT_MS);
  before.ws.terminate();
  const resumeFrom = lastSeq(before);

  await until('3 balls to be missed', async () => {
    const { body } = await call(B, `/api/matches/demo/balls?since=${resumeFrom}`);
    return body.balls.length >= 3;
  }, BALL_WAIT_MS + 9000);

  const after = await connect(B, 'reconnected fan on B', resumeFrom);
  await until('the replay on B to finish', () => after.replayDone, 5000);
  const replayed = after.balls.filter((b) => b.replay).length;
  check(replayed >= 3, `B replayed ${replayed} balls, expected at least 3`);
  await until('a live ball after the replay', () => after.balls.some((b) => !b.replay), BALL_WAIT_MS);
  check(after.balls[0].seq === resumeFrom + 1, `replay on B started at ${after.balls[0].seq}, expected ${resumeFrom + 1}`);
  checkSequence(after);
  pass(`left A after ball ${resumeFrom}, B replayed ${replayed} missed balls and went live, no gaps`);
}

async function checkPushKey() {
  const [a, b] = await Promise.all([A, B].map((base) => call(base, '/api/push/public-key')));
  check(a.body.publicKey && a.body.publicKey === b.body.publicKey, 'the instances use different web push keys');
  pass('both instances use the same web push key');
}

async function main() {
  await checkHealthAndLeader();
  await checkPushKey();
  const clients = await Promise.all(
    [A, B].flatMap((base, n) => Array.from({ length: PER_INSTANCE }, (_, i) => connect(base, `client ${'AB'[n]}${i + 1}`))),
  );
  await Promise.all([checkFanOut(clients), checkAccountsAndChat(clients), checkReconnect()]);
  // again over the whole run, including the balls that arrived during the other checks
  clients.forEach(checkSequence);
  checkLatency(clients);
  await checkOneLeader();
  pass('still one engine leader at the end');
}

let code = 0;
try {
  await main();
  console.log('\nPASS');
} catch (err) {
  console.error(`\nFAIL  ${err.message}`);
  code = 1;
}
sockets.forEach((ws) => ws.terminate());
// give closing sockets a moment: exiting in the middle of that crashes Node on Windows
setTimeout(() => process.exit(code), 250);
