import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { startServer } from './server.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const defaultDist = path.resolve(here, '../../client/dist');

const app = await startServer({
  clientDist: process.env.CLIENT_DIST || (fs.existsSync(defaultDist) ? defaultDist : ''),
});

console.log(`[krikbuzz] ${app.cfg.instanceId} listening on http://localhost:${app.port}`);
console.log(`[krikbuzz] db=${app.ctx.db.kind} bus=${app.ctx.bus.kind} llm=${app.cfg.llmEnabled ? app.cfg.llmModel : 'off'} simulator=${app.cfg.simulator ? `${app.cfg.ballIntervalMs}ms/ball` : 'off'}`);

let closing = false;
const shutdown = async (sig) => {
  if (closing) return;
  closing = true;
  console.log(`[krikbuzz] ${sig}, shutting down`);
  const force = setTimeout(() => process.exit(1), 5000);
  force.unref();
  try {
    await app.close();
  } finally {
    process.exit(0);
  }
};
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
