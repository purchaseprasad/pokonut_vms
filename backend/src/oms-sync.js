// Tells the OMS which orders now have a packing video.
//
//   POST <OMS recording address>   header x-vms-key   body { code: <AWB>, recording_started: true, recording_ended: true, video_url }
//   reply { order_id, awb, recording_started, recording_ended, is_recorded }   (a later call replaces the video_url)
//
// Runs in the background every minute. A recording is reported once its video is safely in cloud storage.
// If the OMS says no for one recording (AWB unknown, not eligible), that recording is retried later, up to 5 times, and the
// reason is kept on the recording row. If the OMS is down, refuses our key or the address is wrong, nothing is counted and
// the next minute tries again.
import { query } from './db.js';
import { config, omsConfigured } from './config.js';

const PER_RUN = 40, MAX_ATTEMPTS = 5, EVERY_MS = 60000;
let running = false;

const link = awb => config.publicUrl ? `${config.publicUrl}/recordings.html?q=${encodeURIComponent(awb)}` : undefined;

export async function syncOnce(fetchFn = fetch) {
  if (!omsConfigured() || !config.oms.recordingUrl || running) return { sent: 0, ok: 0 };
  running = true;
  let sent = 0, ok = 0;
  try {
    const rows = (await query(
      `SELECT id, awb FROM recordings
        WHERE kind = 'pack' AND status IN ('in_r2', 'archived') AND oms_reported_at IS NULL AND oms_attempts < $1
        ORDER BY id LIMIT ${PER_RUN}`, [MAX_ATTEMPTS])).rows;

    for (const r of rows) {
      const video_url = link(r.awb);
      if (!video_url) { console.warn('VMS_PUBLIC_URL is not set, so the OMS cannot be given a video link'); break; }
      let res;
      try {
        res = await fetchFn(config.oms.recordingUrl, {
          method: 'POST',
          headers: { 'x-vms-key': config.oms.key, 'content-type': 'application/json' },
          body: JSON.stringify({ code: r.awb, recording_started: true, recording_ended: true, video_url }),
          signal: AbortSignal.timeout(15000)
        });
      } catch (e) { console.warn('OMS recording report failed (will retry):', e.message); break; }
      sent++;
      if (res.ok) { await query('UPDATE recordings SET oms_reported_at = now(), oms_error = NULL WHERE id = $1', [r.id]); ok++; console.log('OMS told: recording of ' + r.awb + ' reported'); continue; }

      const body = await res.json().catch(() => null);
      // A 404 with no error code in the body is a wrong address, not an unknown AWB.
      const addressProblem = res.status === 404 && !(body && (body.code || body.error));
      if (res.status === 401 || res.status === 403 || res.status >= 500 || addressProblem) {
        console.warn('OMS recording report refused, HTTP ' + res.status + ' at path ' + new URL(config.oms.recordingUrl).pathname + ' (will retry)');
        break;
      }
      await query('UPDATE recordings SET oms_attempts = oms_attempts + 1, oms_error = $2 WHERE id = $1',
        [r.id, String(((body && (body.code || body.error)) || 'HTTP ' + res.status) + (body && body.status ? ' ' + body.status : '')).slice(0, 200)]);
    }
    return { sent, ok };
  } finally { running = false; }
}

export function startOmsSync() {
  if (!omsConfigured()) return;
  const tick = () => syncOnce().catch(e => console.warn('OMS sync error:', e.message));
  setInterval(tick, EVERY_MS).unref();
  setTimeout(tick, 5000).unref();
}
