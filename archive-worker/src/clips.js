// Fetches packing clips from the Hikvision NVR for recordings made in "IP camera" mode.
//
//   node src/clips.js watch        keep running: every 15 s fetch the clips of recordings that have ended
//   node src/clips.js run          fetch what is waiting now, then stop
//   node src/clips.js test PS-01   save a 10 s clip from 2 minutes ago, to check the connection and that the times match
//
// The camera records all day on the NVR. The app only notes when each packing started and stopped; this program then
// asks the NVR for that time range (a few seconds before and after), saves it under ARCHIVE_ROOT and tells the backend.
// Needs ffmpeg on this PC. The NVR password stays in this PC's .env and is never printed.
import fs from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { createHash } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config, requireConfig } from './config.js';
import { api as defaultApi } from './api.js';
import { safeJoin } from './paths.js';

const safe = s => String(s || '').replace(/[^A-Za-z0-9._-]/g, '');
const pad = n => String(n).padStart(2, '0');

let logFile = null;
export function log(msg) {
  const line = `${new Date().toISOString()} ${msg}`;
  console.log(line);
  if (logFile) fs.appendFile(logFile, line + '\n').catch(() => {});
}

// Hikvision time in a URL: 20261218T052100Z
export function hikTime(ms, { timeMode = 'utc', utcOffsetMin = 330 } = {}) {
  const d = new Date(ms + (timeMode === 'local' ? utcOffsetMin * 60000 : 0));
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;
}

// Playback address of one camera channel for a time range. Channel 1 main stream is track 101, channel 2 is 201, ...
export function buildRtspUrl(nvr, channel, startMs, endMs) {
  const track = channel * 100 + (nvr.stream || 1);
  const auth = nvr.user ? encodeURIComponent(nvr.user) + ':' + encodeURIComponent(nvr.password) + '@' : '';
  return `rtsp://${auth}${nvr.host}:${nvr.port || 554}/Streaming/tracks/${track}?starttime=${hikTime(startMs, nvr)}&endtime=${hikTime(endMs, nvr)}`;
}

// videos/<warehouse>/yyyy/mm/dd/<order>_<awb>_<stamp>_v1.mp4 (date in IST), same layout as cloud videos
export function clipRelPath(r) {
  const ist = new Date(new Date(r.started_at).getTime() + 5.5 * 3600000).toISOString();
  const [d, tm] = ist.slice(0, 19).split('T'), [y, m, dd] = d.split('-');
  const stamp = d.replace(/-/g, '') + '-' + tm.replace(/:/g, '');
  return `${safe(r.warehouse) || 'UNKNOWN'}/${y}/${m}/${dd}/${safe(r.order_id)}_${safe(r.awb)}_${stamp}_v${r.version}${r.kind === 'rto' ? '_rto' : ''}.mp4`;
}

// Real fetch: ffmpeg reads the NVR playback stream and writes an MP4. Resolves when the file is complete.
export function ffmpegFetch(url, out, durationSec, nvr = config.nvr) {
  return new Promise((resolve, reject) => {
    const args = ['-hide_banner', '-loglevel', 'error', '-rtsp_transport', 'tcp', '-i', url, '-t', String(durationSec), '-an',
      ...(nvr.transcode ? ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '28', '-pix_fmt', 'yuv420p'] : ['-c:v', 'copy']),
      '-movflags', '+faststart', '-f', 'mp4', '-y', out];
    const p = spawn(nvr.ffmpeg, args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
    let errText = '';
    p.stderr.on('data', d => { errText = (errText + d).slice(-600); });
    // playback runs at about normal speed, so a clip takes about as long as it lasts; give it generously more
    const timer = setTimeout(() => { p.kill(); reject(new Error('timed out waiting for the NVR')); }, (durationSec * 3 + 60) * 1000);
    p.on('error', e => { clearTimeout(timer); reject(new Error(e.code === 'ENOENT' ? 'ffmpeg is not installed (or FFMPEG_PATH is wrong)' : e.message)); });
    p.on('close', code => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(('ffmpeg failed: ' + errText.trim().split('\n').pop()).replace(nvr.password || '\u0000', '***').slice(0, 250)));
    });
  });
}

async function sha256File(file) { const h = createHash('sha256'); await pipeline(createReadStream(file), h); return h.digest('hex'); }
const MIN_CLIP_BYTES = 20 * 1024;                 // anything smaller is an empty or broken clip

// Fetch one recording's clip. Throws when the NVR has nothing for that time.
export async function saveClip(item, { fetcher = ffmpegFetch, root = config.root, nvr = config.nvr } = {}) {
  const channel = nvr.channels[String(item.station || '').toUpperCase()];
  if (!channel) throw new Error(`no camera channel set for station ${item.station || '(none)'} (NVR_CHANNELS)`);
  const startMs = new Date(item.started_at).getTime() - nvr.preSec * 1000;
  const endMs = new Date(item.ended_at).getTime() + nvr.postSec * 1000;
  const rel = clipRelPath(item), final = safeJoin(root, rel), part = final + '.part';
  await fs.mkdir(path.dirname(final), { recursive: true });
  try {
    await fetcher(buildRtspUrl(nvr, channel, startMs, endMs), part, Math.ceil((endMs - startMs) / 1000), nvr);
    const size = (await fs.stat(part)).size;
    if (size < MIN_CLIP_BYTES) throw new Error('the NVR returned an empty clip (is the camera recording at that time?)');
    const fh = await fs.open(part, 'r+'); try { await fh.sync(); } finally { await fh.close(); }
    await fs.rename(part, final);
    return { rel, size, sha256: await sha256File(final) };
  } catch (e) { await fs.rm(part, { force: true }); throw e; }
}

export async function runClips({ api = defaultApi, fetcher, root = config.root, nvr = config.nvr } = {}) {
  const stats = { saved: 0, failed: 0 };
  const items = (await api.clipsPending(50)).recordings;
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const item = items[next++];
      try {
        const c = await saveClip(item, { fetcher, root, nvr });
        await api.clipSaved(item.id, { archive_path: c.rel, size: c.size, sha256: c.sha256 });
        stats.saved++; log(`clip #${item.id} ${item.order_id} (${item.station}) -> ${c.rel} (${(c.size / 1048576).toFixed(1)} MB)`);
      } catch (e) {
        stats.failed++; log(`ERROR clip #${item.id} ${item.order_id} (${item.station}): ${e.message}`);
        await api.clipFailed(item.id, e.message).catch(() => {});
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(nvr.parallel, items.length) }, worker));
  return stats;
}

// ---- command line ----
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const cmd = process.argv[2];
  try {
    requireConfig(['ARCHIVE_ROOT']);
    if (!config.nvr.host || !config.nvr.user || !config.nvr.password || !Object.keys(config.nvr.channels).length)
      throw new Error('Set NVR_HOST, NVR_USER, NVR_PASSWORD and NVR_CHANNELS in .env first.');
    await fs.mkdir(path.join(config.root, 'logs'), { recursive: true });
    logFile = path.join(config.root, 'logs', `clips-${new Date().toISOString().slice(0, 10)}.log`);
    if (cmd === 'test') {
      const station = String(process.argv[3] || '').toUpperCase();
      const channel = config.nvr.channels[station];
      if (!channel) throw new Error('Usage: node src/clips.js test PS-01  (a station listed in NVR_CHANNELS)');
      const end = Date.now() - 120000, start = end - 10000;
      const out = path.join(config.root, 'test_' + station + '.mp4');
      await ffmpegFetch(buildRtspUrl(config.nvr, channel, start, end), out, 10);
      log(`Saved ${out}. It should show ${station} between ${new Date(start).toLocaleTimeString()} and ${new Date(end).toLocaleTimeString()}. Play it: if it shows another time, set NVR_TIME_MODE=local in .env.`);
    } else if (cmd === 'run') {
      requireConfig(['BACKEND_URL', 'ARCHIVE_API_KEY']);
      const s = await runClips(); log(`done: ${s.saved} saved, ${s.failed} failed`); process.exit(s.failed ? 2 : 0);
    } else if (cmd === 'watch') {
      requireConfig(['BACKEND_URL', 'ARCHIVE_API_KEY']);
      log('watching for packing clips (Ctrl+C to stop)');
      for (;;) { try { await runClips(); } catch (e) { log('ERROR ' + e.message); } await new Promise(r => setTimeout(r, 15000)); }
    } else { console.log('Usage: node src/clips.js watch | run | test PS-01'); process.exit(1); }
  } catch (e) { log('FATAL: ' + e.message); process.exit(1); }
}
