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
}
