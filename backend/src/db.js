import pg from 'pg';
import { readFileSync } from 'node:fs';
import { config } from './config.js';

let pool = null;

export function getPool() {
  if (!pool) {
    const local = /localhost|127\.0\.0\.1/.test(config.databaseUrl);
    pool = new pg.Pool({
      connectionString: config.databaseUrl,
      ssl: local ? false : { rejectUnauthorized: false },
      max: 10
    });
  }
  return pool;
}

// Tests inject an in-memory pool.
export function setPool(p) { pool = p; }

export const query = (text, params) => getPool().query(text, params);

export async function migrate() {
  const sql = readFileSync(new URL('../schema.sql', import.meta.url), 'utf8');
  await getPool().query(sql);
  // Supabase publishes every table through a public API (anyone with the project's public key) unless row-level security
  // is on. Turning it on with no policies blocks that API completely. This backend connects as the database owner, which
  // is not affected, so nothing changes for the app. Only done for Supabase; plain Postgres is left alone.
  if (/supabase\.(co|com)/i.test(config.databaseUrl)) {
    await getPool().query(`DO $$ DECLARE t record; BEGIN
      FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' LOOP
        EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t.tablename);
      END LOOP; END $$;`);
  }
}
