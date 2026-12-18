import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import bcrypt from 'bcryptjs';
import { newDb } from 'pg-mem';
import { verifyArchiveToken } from '../src/archive-token.js';
process.env.JWT_SECRET = 'test-secret-test-secret-test-secret';
process.env.ARCHIVE_API_KEY = 'archive-key-for-tests-only';
process.env.ARCHIVE_PLAY_BASE_URL = 'https://archive.test';
process.env.ARCHIVE_PLAY_SECRET = 'play-secret-for-tests-only';
const { setPool, query } = await import('../src/db.js');
const { buildApp } = await import('../src/app.js');

let app, calls = 0;
const stored = new Map();   // fake R2: key -> size
const fakeR2 = {
  presignPut: async (key, type) => 'https://r2.test/put/' + key + '?type=' + type,
  presignGet: async key => 'https://r2.test/get/' + key,
  head: async key => stored.has(key) ? { size: stored.get(key) } : null
};
const ORDER = { awb: 'AWB1001', order_id: '#RM100', warehouse: 'BANGALORE', status: 'unfulfilled',
  items: [{ sku: 'SKU-A', name: 'Coconut Oil', qty: 2 }, { sku: 'SKU-B', name: 'Honey', qty: 1 }], total_qty: 3 };
const fakeLookup = async code => { calls++; return ['AWB1001', '#RM100'].includes(code) ? ORDER : null; };

const login = async (username, password = 'password123') => {
  const r = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password } });
  return r;
};
const H = t => ({ authorization: 'Bearer ' + t });

before(async () => {
  const db = newDb();
  const { Pool } = db.adapters.createPg();
  setPool(new Pool());
  await query(readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
  const hash = await bcrypt.hash('password123', 4);
  for (const [u, role, wh] of [['ravi', 'packer', 'BANGALORE'], ['sita', 'packer', 'BANGALORE'], ['gita', 'packer', 'PINJORE'], ['boss', 'admin', 'BANGALORE']]) {
    await query('INSERT INTO users (username,name,role,warehouse,password_hash) VALUES ($1,$2,$3,$4,$5)', [u, u.toUpperCase(), role, wh, hash]);
  }
  app = await buildApp({ lookup: fakeLookup, r2: fakeR2, logger: false });
});
after(() => app.close());

test('login: wrong password rejected, right password returns token', async () => {
  assert.equal((await login('ravi', 'nope')).statusCode, 401);
  const ok = await login('ravi');
  assert.equal(ok.statusCode, 200);
  assert.ok(ok.json().token);
  assert.equal((await app.inject({ method: 'GET', url: '/api/auth/me' })).statusCode, 401);
});

test('lookup: caches, 404 for unknown, requires login', async () => {
  const t = (await login('ravi')).json().token;
  assert.equal((await app.inject({ method: 'GET', url: '/api/orders/lookup/AWB1001' })).statusCode, 401);
  const a = await app.inject({ method: 'GET', url: '/api/orders/lookup/AWB1001', headers: H(t) });
  assert.equal(a.json().source, 'oms');
  assert.equal(a.json().order.total_qty, 3);
  const b = await app.inject({ method: 'GET', url: '/api/orders/lookup/%23RM100', headers: H(t) });
  assert.equal(b.json().source, 'cache');       // by order id from cache
  assert.equal(calls, 1);
  assert.equal((await app.inject({ method: 'GET', url: '/api/orders/lookup/NOPE', headers: H(t) })).statusCode, 404);
});

test('recording: start, duplicate guard, stop, repack confirm', async () => {
  const t = (await login('ravi')).json().token;
  const s = await app.inject({ method: 'POST', url: '/api/recordings/start', headers: H(t), payload: { awb: 'AWB1001', station: 'PS-01' } });
  assert.equal(s.statusCode, 201);
  const id = s.json().recording.id;

  // someone else can't record the same AWB
  const t2 = (await login('sita')).json().token;
  const dup = await app.inject({ method: 'POST', url: '/api/recordings/start', headers: H(t2), payload: { awb: 'AWB1001' } });
  assert.equal(dup.json().error.code, 'ALREADY_RECORDING');
  // active list after "crash"
  const act = await app.inject({ method: 'GET', url: '/api/recordings/active', headers: H(t) });
  assert.equal(act.json().recordings[0].id, id);

  // other packer can't stop it; owner stops with the phone's end time
  assert.equal((await app.inject({ method: 'POST', url: `/api/recordings/${id}/stop`, headers: H(t2), payload: {} })).statusCode, 403);
  await new Promise(r => setTimeout(r, 1200));
  const stop = await app.inject({ method: 'POST', url: `/api/recordings/${id}/stop`, headers: H(t), payload: { ended_at: new Date().toISOString() } });
  assert.equal(stop.statusCode, 200);
  assert.equal(stop.json().recording.status, 'stopped');
  assert.equal((await app.inject({ method: 'POST', url: `/api/recordings/${id}/stop`, headers: H(t), payload: {} })).json().error.code, 'NOT_RECORDING');

  // second pack needs confirmation, then becomes version 2
  const again = await app.inject({ method: 'POST', url: '/api/recordings/start', headers: H(t), payload: { awb: 'AWB1001' } });
  assert.equal(again.json().error.code, 'ALREADY_PACKED');
  const v2 = await app.inject({ method: 'POST', url: '/api/recordings/start', headers: H(t), payload: { awb: 'AWB1001', confirm_repack: true } });
  assert.equal(v2.json().recording.version, 2);
  await app.inject({ method: 'POST', url: `/api/recordings/${v2.json().recording.id}/fail`, headers: H(t) });
});

test('wrong warehouse is blocked', async () => {
  const g = (await login('gita')).json().token;
  const r = await app.inject({ method: 'POST', url: '/api/recordings/start', headers: H(g), payload: { awb: 'AWB1001' } });
  assert.equal(r.statusCode, 409);
  assert.equal(r.json().error.code, 'WRONG_WAREHOUSE');
});

test('search by order id / awb; packer sees own, admin sees all', async () => {
  const boss = (await login('boss')).json().token;
  const a = await app.inject({ method: 'GET', url: '/api/recordings?q=%23rm100', headers: H(boss) });
  assert.ok(a.json().recordings.length >= 1);
  const b = await app.inject({ method: 'GET', url: '/api/recordings?q=awb1001', headers: H(boss) });
  assert.equal(b.json().recordings.length, a.json().recordings.length);
  const sita = (await login('sita')).json().token;
  assert.equal((await app.inject({ method: 'GET', url: '/api/recordings?q=awb1001', headers: H(sita) })).json().recordings.length, 0);
});

test('validation: missing awb rejected', async () => {
  const t = (await login('ravi')).json().token;
  const r = await app.inject({ method: 'POST', url: '/api/recordings/start', headers: H(t), payload: { station: 'PS-01' } });
  assert.equal(r.statusCode, 400);
});

test('upload: url -> missing -> wrong size -> ok; play permissions; key layout', async () => {
  const t = (await login('sita')).json().token;
  const boss = (await login('boss')).json().token;
  const ravi = (await login('ravi')).json().token;
  const s = await app.inject({ method: 'POST', url: '/api/recordings/start', headers: H(t), payload: { awb: 'AWB1001', confirm_repack: true } });
  const id = s.json().recording.id;
  const up = (tok, p) => app.inject({ method: 'POST', url: `/api/recordings/${id}/upload-url`, headers: H(tok), payload: p });

  // can't upload while still recording
  assert.equal((await up(t, { content_type: 'video/mp4', size: 1000 })).json().error.code, 'BAD_STATE');
  await app.inject({ method: 'POST', url: `/api/recordings/${id}/stop`, headers: H(t), payload: {} });

  assert.equal((await up(t, { content_type: 'text/html', size: 10 })).statusCode, 400);
  assert.equal((await up(ravi, { content_type: 'video/mp4', size: 10 })).statusCode, 403);
  const u = (await up(t, { content_type: 'video/mp4', size: 1000 })).json();
  assert.match(u.key, /^videos\/BANGALORE\/\d{4}\/\d{2}\/\d{2}\/RM100_AWB1001_\d{8}-\d{6}_v\d+\.mp4$/);   // '#' removed from order id
  assert.ok(u.url.startsWith('https://r2.test/put/'));

  const done = body => app.inject({ method: 'POST', url: `/api/recordings/${id}/uploaded`, headers: H(t), payload: body });
  assert.equal((await done({ size: 1000 })).json().error.code, 'UPLOAD_MISSING');
  stored.set(u.key, 999);
  assert.equal((await done({ size: 1000 })).json().error.code, 'SIZE_MISMATCH');
  stored.set(u.key, 1000);
  assert.equal((await done({ size: 1000 })).json().recording.status, 'in_r2');
  assert.equal((await done({ size: 1000 })).statusCode, 200);                     // retry is harmless

  const play = tok => app.inject({ method: 'GET', url: `/api/recordings/${id}/play`, headers: H(tok) });
  assert.ok((await play(t)).json().url.includes(u.key));                         // owner
  assert.ok((await play(boss)).json().url);                                      // admin
  assert.equal((await play(ravi)).statusCode, 403);                              // another packer
  const audit = await query("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'view_video'");
  assert.equal(Number(audit.rows[0].n), 2);
});

test('play: not ready before upload', async () => {
  const boss = (await login('boss')).json().token;
  const list = (await app.inject({ method: 'GET', url: '/api/recordings?q=awb1001', headers: H(boss) })).json().recordings;
  const notReady = list.find(r => r.status === 'stopped');
  assert.ok(notReady, 'expected a stopped recording from the earlier test');
  assert.equal((await app.inject({ method: 'GET', url: `/api/recordings/${notReady.id}/play`, headers: H(boss) })).json().error.code, 'NOT_READY');
});

test('archive: key required, pending -> archived -> r2-deleted -> play from archive -> expired', async () => {
  const K = { 'x-archive-key': 'archive-key-for-tests-only' };
  const boss = (await login('boss')).json().token;
  const get = (url, headers = K) => app.inject({ method: 'GET', url, headers });
  const post = (url, payload = {}, headers = K) => app.inject({ method: 'POST', url, headers, payload });

  assert.equal((await get('/api/archive/pending', {})).statusCode, 401);
  assert.equal((await get('/api/archive/pending', { 'x-archive-key': 'wrong' })).statusCode, 401);
  assert.equal((await get('/api/archive/pending', H(boss))).statusCode, 401);           // a user token is not an archive key

  // a freshly uploaded video is not ready (24h rule); with older_than_hours=0 it is
  const young = (await get('/api/archive/pending')).json().recordings;
  assert.equal(young.length, 0);
  const all = (await get('/api/archive/pending?older_than_hours=0')).json().recordings;
  assert.equal(all.length, 1);
  const rec = all[0];
  assert.ok(rec.r2_key.startsWith('videos/BANGALORE/'));

  // cannot forget the cloud copy before the file is safely archived
  assert.equal((await post(`/api/archive/${rec.id}/r2-deleted`)).json().error.code, 'BAD_STATE');
  // wrong size is refused
  assert.equal((await post(`/api/archive/${rec.id}/archived`, { archive_path: 'BANGALORE/x.mp4', size: 5, sha256: 'a'.repeat(64) })).json().error.code, 'SIZE_MISMATCH');
  const sha = 'b'.repeat(64);
  assert.equal((await post(`/api/archive/${rec.id}/archived`, { archive_path: 'BANGALORE/2026/12/07/x.mp4', size: Number(rec.file_size), sha256: sha })).statusCode, 200);
  assert.equal((await post(`/api/archive/${rec.id}/archived`, { archive_path: 'BANGALORE/2026/12/07/x.mp4', size: Number(rec.file_size), sha256: sha })).statusCode, 200);   // repeat is fine

  // still playable from R2 until the worker deletes it
  assert.ok((await app.inject({ method: 'GET', url: `/api/recordings/${rec.id}/play`, headers: H(boss) })).json().url.startsWith('https://r2.test/get/'));
  assert.equal((await post(`/api/archive/${rec.id}/r2-deleted`)).statusCode, 200);

  // now it plays from the archive PC with a signed, expiring link
  const play = (await app.inject({ method: 'GET', url: `/api/recordings/${rec.id}/play`, headers: H(boss) })).json();
  const u = new URL(play.url);
  assert.equal(u.origin, 'https://archive.test');
  assert.equal(u.pathname, `/v/${rec.id}`);
  assert.ok(verifyArchiveToken('play-secret-for-tests-only', rec.id, u.searchParams.get('exp'), u.searchParams.get('sig')));
  assert.ok(!verifyArchiveToken('play-secret-for-tests-only', rec.id + 1, u.searchParams.get('exp'), u.searchParams.get('sig')));   // not valid for another video
  assert.ok(!verifyArchiveToken('play-secret-for-tests-only', rec.id, Math.floor(Date.now() / 1000) - 5, u.searchParams.get('sig')));

  // retention: nothing expired yet; with days=0 the 60-day rule can be exercised
  assert.equal((await get('/api/archive/expired')).json().recordings.length, 0);
  const ex = (await get('/api/archive/expired?days=1')).json();           // archived just now -> younger than 1 day
  assert.equal(ex.recordings.length, 0);
  await query("UPDATE recordings SET archived_at = now() - interval '61 days' WHERE id = $1", [rec.id]);
  assert.equal((await get('/api/archive/expired')).json().recordings.length, 1);
  assert.equal((await post(`/api/archive/${rec.id}/expired`)).statusCode, 200);
  assert.equal((await app.inject({ method: 'GET', url: `/api/recordings/${rec.id}/play`, headers: H(boss) })).json().error.code, 'EXPIRED');
});

test('stats for admin; packers refused', async () => {
  const boss = (await login('boss')).json().token, ravi = (await login('ravi')).json().token;
  const s = (await app.inject({ method: 'GET', url: '/api/recordings/stats', headers: H(boss) })).json();
  assert.ok(s.by_status.expired && typeof s.r2_percent_of_free_limit === 'number');
  assert.equal((await app.inject({ method: 'GET', url: '/api/recordings/stats', headers: H(ravi) })).statusCode, 403);
});

test('web server does not expose backend or archive-worker files', async () => {
  for (const p of ['/backend/.env.example', '/backend/package.json', '/archive-worker/.env', '/.env', '/server.js']) {
    assert.equal((await app.inject({ method: 'GET', url: p })).statusCode, 404, p);
  }
  assert.equal((await app.inject({ method: 'GET', url: '/login.html' })).statusCode, 200);
});

test('archive: r2-cleanup lists leftovers, :id gives the path', async () => {
  const K = { 'x-archive-key': 'archive-key-for-tests-only' };
  await query("UPDATE recordings SET r2_key = 'videos/BANGALORE/leftover.mp4', status = 'archived', archive_path = 'BANGALORE/leftover.mp4' WHERE id = (SELECT MIN(id) FROM recordings)");
  const c = (await app.inject({ method: 'GET', url: '/api/archive/r2-cleanup', headers: K })).json().recordings;
  assert.equal(c.length, 1);
  const one = (await app.inject({ method: 'GET', url: '/api/archive/' + c[0].id, headers: K })).json();
  assert.equal(one.archive_path, 'BANGALORE/leftover.mp4');
  assert.equal((await app.inject({ method: 'GET', url: '/api/archive/99999', headers: K })).statusCode, 404);
});

test('list: filters, search without #, pagination', async () => {
  const boss = (await login('boss')).json().token;
  const list = async qs => (await app.inject({ method: 'GET', url: '/api/recordings' + qs, headers: H(boss) })).json();
  const all = await list('?limit=100');
  assert.ok(all.recordings.length >= 3);
  assert.equal((await list('?q=%23rm100')).recordings.length, (await list('?q=RM100')).recordings.length);   // '#' optional
  const failed = (await list('?status=failed')).recordings;
  assert.ok(failed.length >= 1 && failed.every(r => r.status === 'failed'));
  const sita = (await list('?employee=sita')).recordings;
  assert.ok(sita.length >= 1 && sita.every(r => r.employee_name === 'SITA'));
  assert.equal((await list('?warehouse=pinjore')).recordings.length, 0);
  // dates are Indian calendar days; today is included, tomorrow is empty
  const istDay = ms => new Date(Date.now() + 5.5 * 3600000 + ms).toISOString().slice(0, 10);
  assert.equal((await list(`?from=${istDay(0)}&to=${istDay(0)}`)).recordings.length, all.recordings.length);
  assert.equal((await list(`?from=${istDay(86400000)}`)).recordings.length, 0);
  assert.equal((await list(`?to=${istDay(-2 * 86400000)}`)).recordings.length, 0);
  const p1 = await list('?limit=1'), p2 = await list('?limit=1&offset=1');
  assert.equal(p1.has_more, true);
  assert.notEqual(p1.recordings[0].id, p2.recordings[0].id);
  const last = await list(`?limit=1&offset=${all.recordings.length - 1}`);
  assert.equal(last.has_more, false);
});

test('summary: totals, per-employee, attention list; staff only', async () => {
  const boss = (await login('boss')).json().token, ravi = (await login('ravi')).json().token;
  const s = (await app.inject({ method: 'GET', url: '/api/recordings/summary?days=7', headers: H(boss) })).json();
  assert.equal(s.total, s.today);                                        // everything in this test run happened today
  assert.ok(s.total >= 3 && s.by_day.length === 1);
  assert.equal(s.by_employee.reduce((n, e) => n + e.count, 0), s.total);
  assert.ok(s.by_employee.some(e => e.name === 'SITA'));
  assert.ok(s.attention.some(a => a.status === 'failed'));
  assert.equal(s.by_warehouse[0].warehouse, 'BANGALORE');
  assert.equal((await app.inject({ method: 'GET', url: '/api/recordings/summary', headers: H(ravi) })).statusCode, 403);
});

test('csv export: admin only, quotes cells, defuses spreadsheet formulas', async () => {
  const boss = (await login('boss')).json().token, ravi = (await login('ravi')).json().token;
  await query("UPDATE recordings SET order_id = '=1+1' WHERE id = (SELECT MAX(id) FROM recordings)");
  const r = await app.inject({ method: 'GET', url: '/api/recordings/export.csv', headers: H(boss) });
  assert.equal(r.statusCode, 200);
  assert.match(r.headers['content-type'], /text\/csv/);
  const lines = r.body.split('\n');
  assert.ok(lines[0].startsWith('"order_id"') || lines[0].startsWith('order_id'));
  assert.ok(r.body.includes('"\'=1+1"'));
  assert.ok(!r.body.includes(',"=1+1"') && !r.body.startsWith('"=1+1"') && !r.body.includes('\n"=1+1"'));
  assert.equal((await app.inject({ method: 'GET', url: '/api/recordings/export.csv', headers: H(ravi) })).statusCode, 403);
});

test('admin from settings: created, unchanged, password change, rejects weak settings', async () => {
  const { seedAdmin } = await import('../src/seed-admin.js');
  const quiet = { warn: () => {} };
  const cfg = (over = {}) => ({ username: 'envadmin', password: 'first-secret-1', name: 'Env Admin', warehouse: 'BANGALORE', ...over });

  assert.equal(await seedAdmin(cfg({ password: '' }), quiet), 'skipped');          // not configured
  assert.equal(await seedAdmin(cfg({ password: 'short' }), quiet), 'skipped');     // too short
  assert.equal(await seedAdmin(cfg({ username: 'bad name!' }), quiet), 'skipped'); // unsafe username
  assert.equal((await login('envadmin', 'first-secret-1')).statusCode, 401);       // nothing was created

  assert.equal(await seedAdmin(cfg(), quiet), 'created');
  const ok = await login('envadmin', 'first-secret-1');
  assert.equal(ok.statusCode, 200);
  assert.equal(ok.json().user.role, 'admin');
  assert.equal(await seedAdmin(cfg(), quiet), 'unchanged');                         // restart changes nothing

  assert.equal(await seedAdmin(cfg({ password: 'second-secret-2' }), quiet), 'updated');
  assert.equal((await login('envadmin', 'first-secret-1')).statusCode, 401);       // old password no longer works
  assert.equal((await login('envadmin', 'second-secret-2')).statusCode, 200);

  // the stored value is a hash, never the password
  const row = (await query("SELECT password_hash FROM users WHERE username = 'envadmin'")).rows[0];
  assert.ok(row.password_hash.startsWith('$2') && !row.password_hash.includes('second-secret-2'));

  // someone demoted or disabled the account: next start restores it
  await query("UPDATE users SET role = 'packer', active = FALSE WHERE username = 'envadmin'");
  assert.equal(await seedAdmin(cfg({ password: 'second-secret-2' }), quiet), 'updated');
  assert.equal((await login('envadmin', 'second-secret-2')).json().user.role, 'admin');
});

test('without OMS / R2 keys: server still works, those features say "not set up"', async () => {
  const { config } = await import('../src/config.js');
  const saved = { k: { ...config.oms }, r: { ...config.r2 } };
  Object.assign(config.oms, { url: '', key: '' });                       // pretend no keys are set,
  Object.assign(config.r2, { accountId: '', accessKeyId: '', secretAccessKey: '', bucket: '' });   // even if a real .env has them
  const bare = await buildApp({ logger: false });          // real OMS + R2 clients
  try {
    const t = (await bare.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'ravi', password: 'password123' } })).json().token;
    const h = { authorization: 'Bearer ' + t };
    assert.equal((await bare.inject({ method: 'GET', url: '/api/auth/me', headers: h })).statusCode, 200);          // login still works
    const lk = await bare.inject({ method: 'GET', url: '/api/orders/lookup/NEVER-SEEN-1', headers: h });
    assert.equal(lk.statusCode, 503);
    assert.equal(lk.json().error.code, 'ORDERS_NOT_CONFIGURED');
    assert.equal((await bare.inject({ method: 'GET', url: '/api/orders/lookup/AWB1001', headers: h })).json().source, 'cache');   // cached orders still served
    const up = await bare.inject({ method: 'POST', url: '/api/recordings/1/upload-url', headers: h, payload: { content_type: 'video/mp4', size: 10 } });
    assert.equal(up.statusCode, 503);
    assert.equal(up.json().error.code, 'R2_NOT_CONFIGURED');
    assert.equal((await bare.inject({ method: 'GET', url: '/api/recordings', headers: h })).statusCode, 200);       // search still works
  } finally {
    Object.assign(config.oms, saved.k); Object.assign(config.r2, saved.r);
    await bare.close();
  }
});

test('accounts: admin creates / edits / disables users; others refused; disabled user is locked out at once', async () => {
  const admin = (await login('boss')).json().token;
  const packer = (await login('ravi')).json().token;
  const mk = (t, payload) => app.inject({ method: 'POST', url: '/api/users', headers: H(t), payload });

  assert.equal((await app.inject({ method: 'GET', url: '/api/users', headers: H(packer) })).statusCode, 403);
  assert.equal((await mk(packer, { username: 'x1', name: 'X', role: 'admin', password: 'longenough1' })).statusCode, 403);

  const list = (await app.inject({ method: 'GET', url: '/api/users', headers: H(admin) })).json().users;
  assert.ok(list.length >= 4 && list.every(u => !('password_hash' in u)));

  const c = await mk(admin, { username: 'New.Viewer', name: 'Nina', role: 'viewer', warehouse: 'PINJORE', password: 'viewer-pass-1' });
  assert.equal(c.statusCode, 201);
  const nina = c.json().user;
  assert.equal(nina.username, 'new.viewer'); assert.equal(nina.role, 'viewer'); assert.equal(nina.warehouse, 'PINJORE');
  assert.equal((await login('new.viewer', 'viewer-pass-1')).statusCode, 200);

  assert.equal((await mk(admin, { username: 'new.viewer', name: 'Dup', role: 'packer', password: 'longenough1' })).statusCode, 409);   // taken
  assert.equal((await mk(admin, { username: 'ab', name: 'Short', role: 'packer', password: 'longenough1' })).statusCode, 400);         // bad username
  assert.equal((await mk(admin, { username: 'weakpw', name: 'W', role: 'packer', password: 'short' })).statusCode, 400);               // weak password
  assert.equal((await mk(admin, { username: 'badrole', name: 'B', role: 'owner', password: 'longenough1' })).statusCode, 400);         // bad role

  const patch = (id, payload, t = admin) => app.inject({ method: 'PATCH', url: '/api/users/' + id, headers: H(t), payload });
  assert.equal((await patch(nina.id, { role: 'packer', name: 'Nina P' })).json().user.role, 'packer');
  assert.equal((await patch(nina.id, { password: 'brand-new-pass' })).statusCode, 200);
  assert.equal((await login('new.viewer', 'viewer-pass-1')).statusCode, 401);          // old password stops working
  const ninaToken = (await login('new.viewer', 'brand-new-pass')).json().token;
  assert.equal((await app.inject({ method: 'GET', url: '/api/auth/me', headers: H(ninaToken) })).statusCode, 200);

  assert.equal((await patch(nina.id, { active: false })).json().user.active, false);
  assert.equal((await app.inject({ method: 'GET', url: '/api/auth/me', headers: H(ninaToken) })).statusCode, 401);   // existing token dead now
  assert.equal((await login('new.viewer', 'brand-new-pass')).statusCode, 401);
  assert.equal((await patch(nina.id, { active: true })).json().user.active, true);

  const boss = list.find(u => u.username === 'boss');
  assert.equal((await patch(boss.id, { active: false })).statusCode, 409);   // cannot lock yourself out
  assert.equal((await patch(boss.id, { role: 'packer' })).statusCode, 409);  // or demote yourself
  assert.equal((await patch(99999, { name: 'Ghost' })).statusCode, 404);
});

test('flipkart import: admin only, groups items by tracking id, scannable and never expires', async () => {
  const admin = (await login('boss')).json().token;
  const packer = (await login('ravi')).json().token;
  const post = (t, payload) => app.inject({ method: 'POST', url: '/api/orders/import-flipkart', headers: H(t), payload });
  const rows = [
    { order_id: 'OD111', awb: 'FMPC0001', status: 'READY_TO_SHIP', sku: 'SKU-A', name: 'Coconut Oil', qty: '2' },
    { order_id: 'OD111', awb: 'FMPC0001', status: 'READY_TO_SHIP', sku: 'SKU-B', name: 'Honey', qty: '1' },
    { order_id: 'OD111', awb: 'FMPC0001', status: 'READY_TO_SHIP', sku: 'SKU-A', name: 'Coconut Oil', qty: '1' },   // same SKU again: quantity adds up
    { order_id: 'OD222', awb: "'FMPC0002", status: 'READY_TO_SHIP', sku: 'SKU-C', name: 'Ghee', qty: '1' },        // leading apostrophe from Excel
    { order_id: 'OD333', awb: '', status: 'X', sku: 'SKU-D', name: 'No tracking', qty: '1' }                        // skipped
  ];
  assert.equal((await post(packer, { warehouse: 'BANGALORE', rows })).statusCode, 403);
  assert.equal((await post(admin, { warehouse: 'MUMBAI', rows })).statusCode, 400);
  assert.equal((await post(admin, { warehouse: 'BANGALORE', rows: [{ order_id: 'OD9', awb: '', sku: '', name: '', qty: '1' }] })).statusCode, 400);

  const r = await post(admin, { warehouse: 'BANGALORE', rows });
  assert.equal(r.statusCode, 200);
  assert.deepEqual([r.json().orders, r.json().created, r.json().updated, r.json().skipped], [2, 2, 0, 1]);

  const look = async code => app.inject({ method: 'GET', url: '/api/orders/lookup/' + encodeURIComponent(code), headers: H(packer) });
  const a = (await look('FMPC0001')).json();
  assert.equal(a.order.order_id, 'OD111'); assert.equal(a.order.total_qty, 4); assert.equal(a.order.items.length, 2);
  assert.equal(a.order.items.find(i => i.sku === 'SKU-A').qty, 3);
  assert.equal((await look('FMPC0002')).statusCode, 200);          // apostrophe removed

  await query('UPDATE orders SET synced_at = $1 WHERE awb = $2', [new Date(Date.now() - 30 * 86400000), 'FMPC0001']);
  assert.equal((await look('FMPC0001')).json().source, 'cache');     // old, but Flipkart orders do not expire

  const again = await post(admin, { warehouse: 'PINJORE', rows: rows.slice(0, 2) });
  assert.deepEqual([again.json().created, again.json().updated], [0, 1]);   // re-upload updates, no duplicates
});

test('a packer\'s own left-over recording no longer blocks them; other packers are still blocked', async () => {
  const t = (await login('gita')).json().token;           // PINJORE packer; use a PINJORE order
  await query("INSERT INTO orders (awb, order_id, warehouse, items, total_qty, status, source) VALUES ('STALE1','#S1','PINJORE','[]',0,'x','flipkart'), ('STALE2','#S2','PINJORE','[]',0,'x','flipkart')");
  const start = (tok, awb) => app.inject({ method: 'POST', url: '/api/recordings/start', headers: H(tok), payload: { awb } });
  const first = await start(t, 'STALE1');
  assert.equal(first.statusCode, 201);
  // phone lost its state and scans the same parcel again: old one is closed, new one starts as version 1
  const again = await start(t, 'STALE1');
  assert.equal(again.statusCode, 201);
  assert.equal(again.json().recording.version, 1);
  const old = (await query('SELECT status FROM recordings WHERE id = $1', [first.json().recording.id])).rows[0];
  assert.equal(old.status, 'failed');
  // moving on to a different parcel while one is still open closes that one too
  assert.equal((await start(t, 'STALE2')).statusCode, 201);
  assert.equal((await query("SELECT COUNT(*)::int AS n FROM recordings WHERE user_id = (SELECT id FROM users WHERE username='gita') AND status='recording'")).rows[0].n, 1);
  // a different packer still cannot take a parcel that is being recorded
  const boss = (await login('boss')).json().token;
  assert.equal((await start(boss, 'STALE2')).json().error.code, 'ALREADY_RECORDING');
  // admin can clear a stuck entry; a packer cannot
  const stuck = (await query("SELECT id FROM recordings WHERE status = 'recording' AND awb = 'STALE2'")).rows[0].id;
  assert.equal((await app.inject({ method: 'POST', url: `/api/recordings/${stuck}/resolve`, headers: H(t) })).statusCode, 403);
  assert.equal((await app.inject({ method: 'POST', url: `/api/recordings/${stuck}/resolve`, headers: H(boss) })).statusCode, 200);
  const sum = (await app.inject({ method: 'GET', url: '/api/recordings/summary?days=1', headers: H(boss) })).json();
  assert.ok(!sum.attention.some(a => a.id === stuck));
});

test('rto unpacking: separate from packing, compares with what was packed, not counted as packing', async () => {
  const boss = (await login('boss')).json().token;
  const post = (url, payload, t = boss) => app.inject({ method: 'POST', url, headers: H(t), payload });
  const get = url => app.inject({ method: 'GET', url, headers: H(boss) });
  const total = async () => (await get('/api/recordings/summary')).json().total;
  await query("INSERT INTO orders (awb, order_id, warehouse, items, total_qty, status, synced_at) VALUES ('RTO1','#R1','PINJORE',$1,3,'x', now() - interval '30 days')", [JSON.stringify(ORDER.items)]);

  const pack = (await post('/api/recordings/start', { awb: 'RTO1' })).json().recording;
  await post(`/api/recordings/${pack.id}/stop`, {});
  const before = await total();
  await query("UPDATE orders SET items = '[]' WHERE awb = 'RTO1'");     // the order changes later

  // an old saved order is enough for a return, the order system is not asked
  const asked = calls;
  assert.equal((await get('/api/orders/lookup/RTO1?purpose=rto')).statusCode, 200);
  assert.equal(calls, asked);

  // no "already packed" question, its own version count, and the packed items come back
  const res = await post('/api/recordings/start', { awb: 'RTO1', kind: 'rto' });
  assert.equal(res.statusCode, 201);
  const rto = res.json().recording;
  assert.equal(rto.version, 1);
  assert.equal(rto.items.length, 2);
  assert.equal(rto.packed.id, pack.id);
  await post(`/api/recordings/${rto.id}/stop`, {});
  assert.equal((await post('/api/recordings/start', { awb: 'RTO1', kind: 'rto' })).json().error.code, 'ALREADY_PACKED');

  const good = [{ received: 2, condition: 'good' }, { received: 1, condition: 'good' }];
  assert.equal((await post(`/api/recordings/${rto.id}/rto-result`, { package: 'sealed', items: good })).json().outcome, 'ok');
  assert.equal((await post(`/api/recordings/${rto.id}/rto-result`, { package: 'tampered', items: good })).json().outcome, 'problem');
  const short = await post(`/api/recordings/${rto.id}/rto-result`, { package: 'sealed', note: 'one missing', items: [{ received: 1, condition: 'good' }, good[1]] });
  assert.equal(short.json().outcome, 'problem');
  assert.equal((await post(`/api/recordings/${rto.id}/rto-result`, { package: 'sealed', items: [good[0]] })).statusCode, 400);
  assert.equal((await post(`/api/recordings/${pack.id}/rto-result`, { package: 'sealed', items: good })).json().error.code, 'NOT_RTO');
  const sita = (await login('sita')).json().token;
  assert.equal((await post(`/api/recordings/${rto.id}/rto-result`, { package: 'sealed', items: good }, sita)).statusCode, 403);

  const list = (await get('/api/recordings?kind=rto&outcome=problem')).json().recordings;
  assert.equal(list.length, 1);
  assert.equal(list[0].rto_result.items[0].received, 1);
  assert.equal(await total(), before);
  assert.match((await get('/api/recordings/export.csv?kind=rto')).body, /SKU-A: 1\/2 good/);
});

test('ip camera: station camera records, archive PC fetches the clip, nothing is uploaded by the phone', async () => {
  const boss = (await login('boss')).json().token;
  const post = (url, payload) => app.inject({ method: 'POST', url, headers: H(boss), payload });
  const key = { 'x-archive-key': 'archive-key-for-tests-only' };
  await query("INSERT INTO orders (awb, order_id, warehouse, items, total_qty, status) VALUES ('CAM1','#C1','BANGALORE',$1,3,'x')", [JSON.stringify(ORDER.items)]);

  assert.equal((await post('/api/recordings/start', { awb: 'CAM1', source: 'ipcam' })).json().error.code, 'VALIDATION_ERROR');   // needs the station
  const rec = (await post('/api/recordings/start', { awb: 'CAM1', station: 'PS-02', source: 'ipcam' })).json().recording;
  assert.equal(rec.source, 'ipcam');
  assert.equal((await app.inject({ method: 'GET', url: '/api/recordings/active', headers: H(boss) })).json().recordings[0].source, 'ipcam');

  // not fetchable while recording, and needs the archive key
  assert.equal((await app.inject({ method: 'GET', url: '/api/archive/clips-pending?wait_sec=0', headers: key })).json().recordings.length, 0);
  assert.equal((await app.inject({ method: 'GET', url: '/api/archive/clips-pending' })).statusCode, 401);
  await post(`/api/recordings/${rec.id}/stop`, {});
  assert.equal((await post(`/api/recordings/${rec.id}/upload-url`, { content_type: 'video/mp4', size: 1000 })).json().error.code, 'IPCAM');

  // the NVR needs a few seconds to finish the clip, so a just-ended recording waits
  assert.equal((await app.inject({ method: 'GET', url: '/api/archive/clips-pending', headers: key })).json().recordings.length, 0);
  const due = (await app.inject({ method: 'GET', url: '/api/archive/clips-pending?wait_sec=0', headers: key })).json().recordings;
  assert.deepEqual([due.length, due[0].station, due[0].id], [1, 'PS-02', rec.id]);

  for (let n = 0; n < 5; n++) await app.inject({ method: 'POST', url: `/api/archive/${rec.id}/clip-failed`, headers: key, payload: { error: 'NVR unreachable' } });
  assert.equal((await app.inject({ method: 'GET', url: '/api/archive/clips-pending?wait_sec=0', headers: key })).json().recordings.length, 0);   // gave up after 5
  const failed = (await app.inject({ method: 'GET', url: '/api/recordings?source=ipcam', headers: H(boss) })).json().recordings[0];
  assert.equal(failed.clip_error, 'NVR unreachable');

  await query('UPDATE recordings SET clip_attempts = 0 WHERE id = $1', [rec.id]);
  const hash = 'a'.repeat(64);
  assert.equal((await app.inject({ method: 'POST', url: `/api/archive/${rec.id}/clip-saved`, headers: key, payload: { archive_path: 'BANGALORE/2026/12/18/x.mp4', size: 5000, sha256: hash } })).statusCode, 200);
  const saved = (await app.inject({ method: 'GET', url: '/api/recordings?source=ipcam', headers: H(boss) })).json().recordings[0];
  assert.deepEqual([saved.status, saved.clip_error, saved.archived], ['archived', null, true]);
  const play = await app.inject({ method: 'GET', url: `/api/recordings/${rec.id}/play`, headers: H(boss) });
  assert.match(play.json().url, /^https:\/\/archive\.test\/v\//);
  // phone recordings are not clip jobs
  assert.equal((await app.inject({ method: 'POST', url: `/api/archive/${await pack_id_for_phone()}/clip-saved`, headers: key, payload: { archive_path: 'x/y.mp4', size: 1, sha256: hash } })).statusCode, 409);
});
async function pack_id_for_phone() { return (await query("SELECT id FROM recordings WHERE source = 'phone' LIMIT 1")).rows[0].id; }
