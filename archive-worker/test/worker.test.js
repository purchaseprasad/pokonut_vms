import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';

process.env.ARCHIVE_ROOT = path.join(os.tmpdir(), 'pokonut-archive-test-' + process.pid);
const { runArchive, runPrune, copyToDisk } = await import('../src/archive.js');
const { createPlayer } = await import('../src/player.js');
const { signArchiveToken } = await import('../src/token.js');
const { safeJoin } = await import('../src/paths.js');

const ROOT = path.resolve(process.env.ARCHIVE_ROOT);
const sha = b => createHash('sha256').update(b).digest('hex');
const video = n => Buffer.alloc(n, 7);

// ---- fakes: R2 bucket + backend, both in memory, with an event log to check ordering ----
function makeWorld(items, { failRemove = false } = {}) {
  const events = [], bucket = new Map(), db = new Map();
  for (const i of items) { bucket.set(i.r2_key, i.data); db.set(i.id, { ...i, status: 'in_r2', file_size: i.size ?? i.data.length }); }
  const r2 = {
    head: async k => bucket.has(k) ? { size: bucket.get(k).length } : null,
    stream: async k => Readable.from([bucket.get(k)]),
    remove: async k => { if (failRemove) throw new Error('R2 down'); events.push('r2.remove:' + k); bucket.delete(k); }
  };
  const api = {
    pending: async () => ({ recordings: [...db.values()].filter(r => r.status === 'in_r2') }),
    cleanup: async () => ({ recordings: [...db.values()].filter(r => r.status === 'archived' && r.r2_key) }),
    archived: async (id, b) => { events.push('api.archived:' + id); Object.assign(db.get(id), { status: 'archived', archive_path: b.archive_path, sha: b.sha256, archived_at: '2020-01-01' }); return {}; },
    r2Deleted: async id => { events.push('api.r2Deleted:' + id); db.get(id).r2_key = null; return {}; },
    expired: async () => ({ recordings: [...db.values()].filter(r => r.status === 'archived' && !r.r2_key) }),
    expire: async id => { events.push('api.expire:' + id); db.get(id).status = 'expired'; return {}; },
    one: async id => { const r = db.get(id); if (!r) { const e = new Error('Recording not found'); e.status = 404; throw e; } return { id, status: r.status, archive_path: r.archive_path }; }
  };
  return { events, bucket, db, r2, api };
}
const item = (id, n, key = `videos/BANGALORE/2026/12/07/RM${id}_AWB${id}_x_v1.mp4`) => ({ id, order_id: '#RM' + id, r2_key: key, data: video(n) });

before(() => fs.mkdir(ROOT, { recursive: true }));
after(() => fs.rm(ROOT, { recursive: true, force: true }));

test('archives: file on disk is identical, backend told BEFORE R2 delete', async () => {
  const w = makeWorld([item(1, 5000), item(2, 7000)]);
  const s = await runArchive({ r2: w.r2, api: w.api, root: ROOT, minFreeBytes: 1 });
  assert.deepEqual([s.copied, s.failed], [2, 0]);
  const f = path.join(ROOT, 'BANGALORE/2026/12/07/RM1_AWB1_x_v1.mp4');
  assert.deepEqual(await fs.readFile(f), video(5000));
  assert.equal(w.db.get(1).sha, sha(video(5000)));
  const i = w.events;
  assert.ok(i.indexOf('api.archived:1') < i.indexOf('r2.remove:videos/BANGALORE/2026/12/07/RM1_AWB1_x_v1.mp4'), 'must record archive before deleting cloud copy');
  assert.equal(w.bucket.size, 0);
  assert.deepEqual((await fs.readdir(path.dirname(f))).filter(n => n.endsWith('.part')), []);
});

test('wrong size in R2: nothing is deleted, not marked archived', async () => {
  const bad = item(3, 4000); bad.size = 9999;                 // backend thinks 9999 bytes
  const w = makeWorld([bad]);
  const s = await runArchive({ r2: w.r2, api: w.api, root: ROOT, minFreeBytes: 1 });
  assert.equal(s.failed, 1);
  assert.equal(w.bucket.size, 1);                              // still in the cloud
  assert.equal(w.db.get(3).status, 'in_r2');
  assert.deepEqual(w.events, []);
  await assert.rejects(fs.stat(path.join(ROOT, 'BANGALORE/2026/12/07/RM3_AWB3_x_v1.mp4')));
});

test('R2 delete fails: stays archived, next run cleans the leftover', async () => {
  const w = makeWorld([item(4, 3000)], { failRemove: true });
  const s1 = await runArchive({ r2: w.r2, api: w.api, root: ROOT, minFreeBytes: 1 });
  assert.equal(s1.failed, 1);
  assert.equal(w.db.get(4).status, 'archived');               // safely on disk
  assert.ok(w.db.get(4).r2_key);                               // cloud copy remembered
  w.r2.remove = async k => { w.bucket.delete(k); };           // R2 back up
  const s2 = await runArchive({ r2: w.r2, api: w.api, root: ROOT, minFreeBytes: 1 });
  assert.equal(s2.cleaned, 1);
  assert.equal(w.db.get(4).r2_key, null);
});

test('re-run after a crash reuses the finished file; never overwrites a different one', async () => {
  const w = makeWorld([item(5, 2000)]);
  const first = await copyToDisk(w.db.get(5), { r2: w.r2, root: ROOT });
  const again = await copyToDisk(w.db.get(5), { r2: w.r2, root: ROOT });
  assert.equal(first.sha256, again.sha256);
  const f = path.join(ROOT, first.rel); await fs.writeFile(f, video(10));        // corrupt it
  await assert.rejects(copyToDisk(w.db.get(5), { r2: w.r2, root: ROOT }), /different size/);
  assert.deepEqual(await fs.readFile(f), video(10));                              // untouched
});

test('disk almost full: stops before copying', async () => {
  const w = makeWorld([item(6, 1000)]);
  const s = await runArchive({ r2: w.r2, api: w.api, root: ROOT, minFreeBytes: 1e18 });
  assert.equal(s.copied, 0); assert.equal(s.failed, 1); assert.equal(w.bucket.size, 1);
});

test('unsafe paths are refused', () => {
  for (const bad of ['../x.mp4', 'a/../../x', '/etc/passwd', 'C:/x', 'a//b', 'a/b c.mp4', '']) assert.throws(() => safeJoin(ROOT, bad), undefined, bad);
  assert.ok(safeJoin(ROOT, 'BANGALORE/2026/12/07/a.mp4').startsWith(ROOT));
});

test('prune: dry run keeps files; --delete removes and expires', async () => {
  const w = makeWorld([item(7, 1500)]);
  await runArchive({ r2: w.r2, api: w.api, root: ROOT, minFreeBytes: 1 });
  const f = path.join(ROOT, 'BANGALORE/2026/12/07/RM7_AWB7_x_v1.mp4');
  await runPrune({ doDelete: false, api: w.api, root: ROOT });
  await fs.stat(f); assert.equal(w.db.get(7).status, 'archived');
  await runPrune({ doDelete: true, api: w.api, root: ROOT });
  await assert.rejects(fs.stat(f)); assert.equal(w.db.get(7).status, 'expired');
});

test('player: signed link, range requests, rejects bad/expired/forged links', async () => {
  const w = makeWorld([item(8, 10000)]);
  await runArchive({ r2: w.r2, api: w.api, root: ROOT, minFreeBytes: 1 });
  const secret = 'player-secret-for-tests';
  const srv = createPlayer({ api: w.api, root: ROOT, secret }).listen(0, '127.0.0.1');
  await new Promise(r => srv.once('listening', r));
  const base = 'http://127.0.0.1:' + srv.address().port;
  const link = (id, exp = Math.floor(Date.now() / 1000) + 300, sig = signArchiveToken(secret, id, exp)) => `${base}/v/${id}?exp=${exp}&sig=${sig}`;
  try {
    const full = await fetch(link(8)); assert.equal(full.status, 200);
    assert.equal(full.headers.get('content-type'), 'video/mp4');
    assert.equal((await full.arrayBuffer()).byteLength, 10000);
    const part = await fetch(link(8), { headers: { Range: 'bytes=100-199' } });
    assert.equal(part.status, 206); assert.equal(part.headers.get('content-range'), 'bytes 100-199/10000');
    assert.equal((await part.arrayBuffer()).byteLength, 100);
    assert.equal((await fetch(link(8), { headers: { Range: 'bytes=-50' } })).headers.get('content-range'), 'bytes 9950-9999/10000');
    assert.equal((await fetch(link(8), { headers: { Range: 'bytes=99999-' } })).status, 416);
    assert.equal((await fetch(`${base}/v/8`)).status, 403);                                          // no signature
    assert.equal((await fetch(link(8, undefined, 'f'.repeat(64)))).status, 403);                      // forged
    assert.equal((await fetch(link(8, Math.floor(Date.now() / 1000) - 10))).status, 403);            // expired
    assert.equal((await fetch(link(9))).status, 404);                                                   // validly signed, but no such video
    const sig8 = signArchiveToken(secret, 8, Math.floor(Date.now() / 1000) + 300);
    assert.equal((await fetch(`${base}/v/9?exp=${Math.floor(Date.now() / 1000) + 300}&sig=${sig8}`)).status, 403);   // signature for 8 can't open 9
    assert.equal((await fetch(`${base}/etc/passwd`)).status, 404);
  } finally { srv.close(); }
});
