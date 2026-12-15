// Copies the whole database from one Postgres to another (Render -> Supabase).
//
//   SOURCE_DATABASE_URL = the old database   (only read, never changed)
//   TARGET_DATABASE_URL = the new, EMPTY database
//
// Both addresses are read from this terminal's environment only. This script does not load any .env file and never prints
// an address or password. Safe to re-run: it refuses to copy into a database that already has data.
import pg from 'pg';
import { readFileSync } from 'node:fs';

const SRC = process.env.SOURCE_DATABASE_URL, DST = process.env.TARGET_DATABASE_URL;
if (!SRC || !DST) { console.error('Set SOURCE_DATABASE_URL and TARGET_DATABASE_URL in this terminal first.'); process.exit(1); }
if (SRC === DST) { console.error('Source and target are the same database. Stopping.'); process.exit(1); }

const connect = async url => {
  const local = /localhost|127\.0\.0\.1/.test(url);
  const c = new pg.Client({ connectionString: url, ssl: local ? false : { rejectUnauthorized: false } });
  await c.connect();
  return c;
};

const TABLES = ['users', 'orders', 'recordings', 'audit_log'];        // parents first (recordings points at users)
const SERIAL = ['users', 'recordings', 'audit_log'];                   // tables with an id counter to carry on from
const asParam = v => (v !== null && typeof v === 'object' && !(v instanceof Date) && !Buffer.isBuffer(v)) ? JSON.stringify(v) : v;   // jsonb values

const src = await connect(SRC), dst = await connect(DST);
try {
  console.log('Connected to both databases.');
  await dst.query(readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));       // create the tables on the new database

  for (const t of TABLES) {
    const n = Number((await dst.query(`SELECT COUNT(*) AS n FROM ${t}`)).rows[0].n);
    if (n > 0) throw new Error(`The new database already has data in "${t}". It must be empty. Nothing was copied.`);
  }

  await dst.query('BEGIN');
  for (const t of TABLES) {
    const have = new Set((await dst.query("SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1", [t])).rows.map(r => r.column_name));
    const rows = (await src.query(`SELECT * FROM ${t} ORDER BY 1`)).rows;
    if (!rows.length) { console.log(`${t}: 0 rows`); continue; }
    const cols = Object.keys(rows[0]).filter(c => have.has(c));
    for (let i = 0; i < rows.length; i += 200) {
      const chunk = rows.slice(i, i + 200), params = [];
      const values = chunk.map(r => '(' + cols.map(c => { params.push(asParam(r[c])); return '$' + params.length; }).join(',') + ')').join(',');
      await dst.query(`INSERT INTO ${t} (${cols.map(c => '"' + c + '"').join(',')}) VALUES ${values}`, params);
    }
    console.log(`${t}: copied ${rows.length} rows`);
  }
  for (const t of SERIAL) {
    await dst.query(`SELECT setval(pg_get_serial_sequence('${t}', 'id'), COALESCE((SELECT MAX(id) FROM ${t}), 1), (SELECT MAX(id) FROM ${t}) IS NOT NULL)`);
  }
  await dst.query('COMMIT');

  console.log('\nCheck - rows in old database vs new database:');
  let same = true;
  for (const t of TABLES) {
    const a = Number((await src.query(`SELECT COUNT(*) AS n FROM ${t}`)).rows[0].n), b = Number((await dst.query(`SELECT COUNT(*) AS n FROM ${t}`)).rows[0].n);
    if (a !== b) same = false;
    console.log(`  ${t.padEnd(11)} ${String(a).padStart(7)}  ${String(b).padStart(7)}  ${a === b ? 'OK' : 'MISMATCH'}`);
  }
  console.log(same ? '\nAll counts match. The copy is complete.' : '\nCounts do NOT match. Do not switch yet; tell me what you see.');
  process.exitCode = same ? 0 : 2;
} catch (e) {
  try { await dst.query('ROLLBACK'); } catch { }
  console.error('\nStopped: ' + e.message.replace(/postgres(ql)?:\/\/\S+/g, '[address hidden]'));
  process.exitCode = 1;
} finally {
  await src.end(); await dst.end();
}
