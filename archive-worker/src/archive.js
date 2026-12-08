// Usage:
//   node src/archive.js run            copy videos older than 24h from R2 to this PC, verify, then delete from R2
//   node src/archive.js prune          list archived videos past retention (default 60 days), dry run
//   node src/archive.js prune --delete actually delete those files from this PC
import fs from 'node:fs/promises';
import { createWriteStream, existsSync, readFileSync, createReadStream } from 'node:fs';
import { createHash } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config, requireConfig } from './config.js';
import { api as defaultApi } from './api.js';
import { r2 as defaultR2 } from './r2.js';
import { safeJoin, relFromKey } from './paths.js';

let logFile = null;
export function log(msg) {
  const line = `${new Date().toISOString()} ${msg}`;
  console.log(line);
  if (logFile) fs.appendFile(logFile, line + '\n').catch(() => {});
}

async function sha256File(file) {
  const h = createHash('sha256');
  await pipeline(createReadStream(file), h);
  return h.digest('hex');
}

// Download one object to disk, check its size, hash it, fsync, then move it into place.
export async function copyToDisk(item, { r2 = defaultR2, root = config.root } = {}) {
  const rel = relFromKey(item.r2_key);
  const final = safeJoin(root, rel);
  const expected = Number(item.file_size);

  if (existsSync(final)) {                         // finished in an earlier run (e.g. crashed before telling the backend)
    const st = await fs.stat(final);
    if (st.size !== expected) throw new Error(`file already exists with a different size, not overwriting: ${rel}`);
    return { rel, size: st.size, sha256: await sha256File(final) };
  }
  const head = await r2.head(item.r2_key);
  if (!head) throw new Error('object missing in R2: ' + item.r2_key);
  if (expected && head.size !== expected) throw new Error(`R2 size ${head.size} differs from recorded ${expected}`);

  await fs.mkdir(path.dirname(final), { recursive: true });
  const part = final + '.part';
  const hash = createHash('sha256');
  let bytes = 0;
  const meter = new Transform({ transform(chunk, _e, cb) { bytes += chunk.length; hash.update(chunk); cb(null, chunk); } });
  const out = createWriteStream(part);
  try {
    await pipeline(await r2.stream(item.r2_key), meter, out);
    const fh = await fs.open(part, 'r+'); try { await fh.sync(); } finally { await fh.close(); }   // flush to the physical disk
    if (bytes !== head.size) throw new Error(`downloaded ${bytes} bytes, expected ${head.size}`);
    const onDisk = (await fs.stat(part)).size;
    if (onDisk !== head.size) throw new Error(`file on disk is ${onDisk} bytes, expected ${head.size}`);
    await fs.rename(part, final);
  } catch (e) { await fs.rm(part, { force: true }); throw e; }
  return { rel, size: bytes, sha256: hash.digest('hex') };
}

async function freeBytes(dir) { const s = await fs.statfs(dir); return Number(s.bavail) * Number(s.bsize); }

// One lock so two runs never copy the same files at once.
async function withLock(root, fn) {
  const lock = path.join(root, '.archive.lock');
  try {
    const old = JSON.parse(readFileSync(lock, 'utf8'));
    let alive = false; try { process.kill(old.pid, 0); alive = true; } catch { /* not running */ }
    if (alive && Date.now() - old.at < 6 * 3600 * 1000) throw new Error('another archive run is still working (pid ' + old.pid + ')');
  } catch (e) { if (e.message.startsWith('another')) throw e; }
  await fs.writeFile(lock, JSON.stringify({ pid: process.pid, at: Date.now() }));
  try { return await fn(); } finally { await fs.rm(lock, { force: true }); }
}

// olderThanHours: undefined = the backend's ARCHIVE_AFTER_HOURS (24); 0 = move everything in R2 now.
export async function runArchive({ r2 = defaultR2, api = defaultApi, root = config.root, minFreeBytes = config.minFreeBytes, olderThanHours } = {}) {
  await fs.mkdir(root, { recursive: true });   // first run: create the archive folder (fails if the drive is missing)
  const stats = { copied: 0, bytes: 0, failed: 0, cleaned: 0 };
  // 1. finish old business: R2 copies we archived but could not delete
  for (const x of (await api.cleanup()).recordings) {
    try { await r2.remove(x.r2_key); await api.r2Deleted(x.id); stats.cleaned++; log(`cleaned leftover R2 copy of #${x.id}`); }
    catch (e) { stats.failed++; log(`ERROR cleanup #${x.id}: ${e.message}`); }
  }
  // 2. archive new videos
  let seen = 0;
  while (seen < config.maxPerRun) {
    const batch = (await api.pending(50, olderThanHours)).recordings.filter(x => !stats.skipIds?.has(x.id));
    if (!batch.length) break;
    for (const item of batch) {
      seen++;
      if ((await freeBytes(root)) - Number(item.file_size || 0) < minFreeBytes) {
        log(`STOP: less than ${(minFreeBytes / 1024 ** 3).toFixed(0)} GB would be free on the archive drive. Nothing was deleted from R2 for the rest.`);
        stats.failed++; return stats;
      }
      try {
        const done = await copyToDisk(item, { r2, root });
        await api.archived(item.id, { archive_path: done.rel, size: done.size, sha256: done.sha256 });   // backend records it first...
        await r2.remove(item.r2_key);                                                                    // ...only then is the cloud copy removed
        await api.r2Deleted(item.id);
        stats.copied++; stats.bytes += done.size;
        log(`archived #${item.id} ${item.order_id} -> ${done.rel} (${(done.size / 1048576).toFixed(1)} MB)`);
      } catch (e) {
        stats.failed++; (stats.skipIds ||= new Set()).add(item.id);
        log(`ERROR #${item.id} ${item.order_id}: ${e.message}`);
      }
    }
  }
  return stats;
}

export async function runPrune({ doDelete, api = defaultApi, root = config.root }) {
  const list = (await api.expired()).recordings;
  if (!list.length) { log('nothing past retention'); return 0; }
  for (const x of list) {
    const file = safeJoin(root, x.archive_path);
    if (!doDelete) { log(`[dry run] would delete #${x.id} ${x.order_id} ${x.archive_path} (archived ${x.archived_at})`); continue; }
    await fs.rm(file, { force: true });
    await api.expire(x.id);
    log(`deleted #${x.id} ${x.order_id} ${x.archive_path}`);
  }
  if (!doDelete) log(`${list.length} file(s) past retention. Run "node src/archive.js prune --delete" to remove them.`);
  return list.length;
}

// ---- command line ----
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const cmd = process.argv[2];
  try {
    requireConfig(['BACKEND_URL', 'ARCHIVE_API_KEY', 'ARCHIVE_ROOT', 'R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_BUCKET']);
    await fs.mkdir(path.join(config.root, 'logs'), { recursive: true });
    logFile = path.join(config.root, 'logs', `archive-${new Date().toISOString().slice(0, 10)}.log`);
    if (cmd === 'run') {
      const s = await withLock(config.root, () => runArchive({ olderThanHours: process.argv.includes('--now') ? 0 : undefined }));
      log(`done: ${s.copied} archived (${(s.bytes / 1048576).toFixed(0)} MB), ${s.cleaned} cleaned, ${s.failed} failed`);
      process.exit(s.failed ? 2 : 0);
    } else if (cmd === 'prune') {
      await withLock(config.root, () => runPrune({ doDelete: process.argv.includes('--delete') }));
    } else { console.log('Usage: node src/archive.js run | prune [--delete]'); process.exit(1); }
  } catch (e) { log('FATAL: ' + e.message); process.exit(1); }
}
