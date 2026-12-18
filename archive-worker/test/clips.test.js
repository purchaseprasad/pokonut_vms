import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { hikTime, buildRtspUrl, clipRelPath, saveClip, runClips } from '../src/clips.js';

const nvr = { host: '192.168.0.50', port: 554, user: 'view', password: 'p@ss/w:rd', channels: { 'PS-01': 1, 'PS-02': 2 }, timeMode: 'utc', utcOffsetMin: 330, stream: 1, preSec: 5, postSec: 10, parallel: 2 };
const rec = (id, station = 'PS-01') => ({ id, order_id: '#RM' + id, awb: 'AWB' + id, warehouse: 'BANGALORE', station, version: 1, kind: 'pack',
  started_at: '2026-12-18T05:21:00.000Z', ended_at: '2026-12-18T05:22:10.000Z' });
const root = () => fs.mkdtemp(path.join(os.tmpdir(), 'pokonut-clips-'));
const good = async (_url, out) => fs.writeFile(out, Buffer.alloc(40000, 3));

test('Hikvision times and playback address', () => {
  assert.equal(hikTime(Date.UTC(2026, 11, 18, 5, 21, 0)), '20261218T052100Z');
  assert.equal(hikTime(Date.UTC(2026, 11, 18, 5, 21, 0), { timeMode: 'local', utcOffsetMin: 330 }), '20261218T105100Z');
  const url = buildRtspUrl(nvr, 2, Date.UTC(2026, 11, 18, 5, 20, 55), Date.UTC(2026, 11, 18, 5, 22, 20));
  assert.equal(url, 'rtsp://view:p%40ss%2Fw%3Ard@192.168.0.50:554/Streaming/tracks/201?starttime=20261218T052055Z&endtime=20261218T052220Z');
});

test('clip path is IST based, safe and matches the cloud layout', () => {
  assert.equal(clipRelPath(rec(7)), 'BANGALORE/2026/12/18/RM7_AWB7_20261218-105100_v1.mp4');
  assert.equal(clipRelPath({ ...rec(7), kind: 'rto', version: 2 }), 'BANGALORE/2026/12/18/RM7_AWB7_20261218-105100_v2_rto.mp4');
});

test('saveClip: asks for the padded time range, saves the file and hashes it', async () => {
  const r = await root(); let seen;
  const c = await saveClip(rec(1), { root: r, nvr, fetcher: async (url, out, secs) => { seen = { url, secs }; await good(url, out); } });
  assert.match(seen.url, /tracks\/101\?starttime=20261218T052055Z&endtime=20261218T052220Z$/);
  assert.equal(seen.secs, 85);
  assert.equal(c.size, 40000);
  assert.equal(c.sha256, createHash('sha256').update(Buffer.alloc(40000, 3)).digest('hex'));
  assert.equal((await fs.readdir(path.dirname(path.join(r, c.rel)))).filter(n => n.endsWith('.part')).length, 0);
  await fs.rm(r, { recursive: true });
});

test('saveClip: empty clip, fetch error and unknown station leave nothing behind', async () => {
  const r = await root();
  await assert.rejects(saveClip(rec(2), { root: r, nvr, fetcher: async (_u, out) => fs.writeFile(out, 'x') }), /empty clip/);
  await assert.rejects(saveClip(rec(3), { root: r, nvr, fetcher: async () => { throw new Error('NVR said no'); } }), /NVR said no/);
  await assert.rejects(saveClip(rec(4, 'PS-09'), { root: r, nvr, fetcher: good }), /no camera channel/);
  const left = []; for await (const f of fs.glob(path.join(r, '**/*.*'))) left.push(f);
  assert.deepEqual(left, []);
  await fs.rm(r, { recursive: true });
});

test('runClips: tells the backend about every clip, saved or failed', async () => {
  const r = await root(), said = [];
  const api = {
    clipsPending: async () => ({ recordings: [rec(10), rec(11, 'PS-09'), rec(12, 'PS-02')] }),
    clipSaved: async (id, b) => said.push(['saved', id, b.archive_path]),
    clipFailed: async (id, e) => said.push(['failed', id, e])
  };
  const s = await runClips({ api, root: r, nvr, fetcher: good });
  assert.deepEqual([s.saved, s.failed], [2, 1]);
  assert.deepEqual(said.map(x => x.slice(0, 2)).sort(), [['failed', 11], ['saved', 10], ['saved', 12]]);
  assert.match(said.find(x => x[1] === 11)[2], /no camera channel/);
  await fs.rm(r, { recursive: true });
});
