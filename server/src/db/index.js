import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const schemaSql = fs.readFileSync(path.join(here, 'schema.sql'), 'utf8');
const SCHEMA_LOCK = 5274001; // arbitrary, only has to be the same on every instance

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
      // CREATE TABLE IF NOT EXISTS can still fail when two instances run it at the same
      // moment on an empty database, so they take turns. A multi-statement query is one
      // transaction, and the lock is released when it ends.
      migrate: (text) => pool.query(`SELECT pg_advisory_xact_lock(${SCHEMA_LOCK});\n${text}`),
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
      migrate: (text) => pglite.exec(text),
      close: () => pglite.close(),
    };
  }
  await db.migrate(schemaSql);
  return db;
}
