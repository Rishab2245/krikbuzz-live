import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const schemaSql = fs.readFileSync(path.join(here, 'schema.sql'), 'utf8');

/**
 * Tiny database wrapper so the rest of the code only sees `query(text, params)`.
 * - DATABASE_URL set  -> node-postgres pool (production, multiple instances)
 * - otherwise         -> PGlite, a real Postgres compiled to wasm (zero-setup local dev / tests)
 * pgliteDir === 'memory' keeps everything in RAM (used by the test suite).
 */
export async function createDb(cfg) {
  let db;
  if (cfg.databaseUrl) {
    const { default: pg } = await import('pg');
    const ssl = /sslmode=require|neon\.tech|render\.com|supabase/.test(cfg.databaseUrl)
      ? { rejectUnauthorized: false }
      : undefined;
    const pool = new pg.Pool({ connectionString: cfg.databaseUrl, ssl, max: 10 });
    db = {
      kind: 'postgres',
      query: (text, params) => pool.query(text, params),
      exec: (text) => pool.query(text),
      close: () => pool.end(),
    };
  } else {
    const { PGlite } = await import('@electric-sql/pglite');
    let pglite;
    if (cfg.pgliteDir === 'memory') {
      pglite = new PGlite();
    } else {
      fs.mkdirSync(cfg.pgliteDir, { recursive: true });
      pglite = new PGlite(cfg.pgliteDir);
    }
    await pglite.waitReady;
    db = {
      kind: 'pglite',
      query: (text, params) => pglite.query(text, params),
      exec: (text) => pglite.exec(text),
      close: () => pglite.close(),
    };
  }
  await db.exec(schemaSql);
  return db;
}
