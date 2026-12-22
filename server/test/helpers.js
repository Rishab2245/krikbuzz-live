import request from 'supertest';
import WebSocket from 'ws';
import { startServer } from '../src/server.js';

export const quietLog = { info() {}, warn() {}, error() {}, debug() {} };

export async function bootTestServer(overrides = {}, deps = {}) {
  const app = await startServer(
    {
      port: 0,
      pgliteDir: 'memory',
      databaseUrl: '',
      redisUrl: '',
      simulator: false,
      jwtSecret: 'test-secret',
      oversPerInnings: 2,
      llmBaseUrl: '',
      llmModel: '',
      ...overrides,
    },
    { llm: null, log: quietLog, ...deps },
  );
  const engine = app.ctx.engines.demo;
  const api = () => request(app.server);
  const base = `http://127.0.0.1:${app.port}`;
  const wsUrl = (q) => `ws://127.0.0.1:${app.port}/ws?${q}`;
  return { ...app, engine, api, base, wsUrl };
}

let n = 0;
export async function signupFan(api, name = 'Fan') {
  n += 1;
  const email = `fan${Date.now()}${n}@test.dev`;
  const res = await api().post('/api/auth/signup').send({ email, password: 'secret123', name: `${name} ${n}` });
  return { token: res.body.token, user: res.body.user, email };
}

export async function loginAdmin(api) {
  const res = await api().post('/api/auth/login').send({ email: 'admin@krikbuzz.test', password: 'Admin@123' });
  return res.body.token;
}

/** Opens a socket and collects every JSON message it receives. */
export function openSocket(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const messages = [];
    const waiters = [];
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString());
      msg._receivedAt = Date.now();
      messages.push(msg);
      for (const w of [...waiters]) {
        if (w.pred(messages)) {
          waiters.splice(waiters.indexOf(w), 1);
          w.resolve(messages);
        }
      }
    });
    ws.on('open', () => resolve({
      ws,
      messages,
      balls: () => messages.filter((m) => m.type === 'ball'),
      waitFor(pred, timeoutMs = 4000) {
        if (pred(messages)) return Promise.resolve(messages);
        return new Promise((res, rej) => {
          const w = { pred, resolve: res };
          waiters.push(w);
          setTimeout(() => rej(new Error(`timed out waiting; got ${messages.map((m) => m.type + (m.seq ?? '')).join(',')}`)), timeoutMs);
        });
      },
      close: () => ws.close(),
    }));
    ws.on('error', reject);
  });
}
