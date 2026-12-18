import { timingSafeEqual } from 'node:crypto';
import { query } from '../db.js';
import { config } from '../config.js';

const err = (reply, status, code, message) => reply.code(status).send({ error: { code, message } });

// Used only by the hard-disk PC's archive worker. Protected by a shared key, not a user login.
export default async function (app) {
  app.addHook('preHandler', async (req, reply) => {
    const want = Buffer.from(config.archiveKey || '');
    const got = Buffer.from(String(req.headers['x-archive-key'] || ''));
    if (!want.length || want.length !== got.length || !timingSafeEqual(want, got)) {
      return err(reply, 401, 'UNAUTHORIZED', 'Bad archive key');
    }
  });

  // Videos in R2 for more than N hours, oldest first
  app.get('/pending', async req => {
    const hours = Math.max(0, Number(req.query.older_than_hours ?? config.archive.afterHours));
    const limit = Math.min(Number(req.query.limit) || 50, 200);
    const cutoff = new Date(Date.now() - hours * 3600000).toISOString();
    const { rows } = await query(
      `SELECT id, order_id, awb, warehouse, r2_key, file_size, uploaded_at FROM recordings
        WHERE status = 'in_r2' AND r2_key IS NOT NULL AND uploaded_at < $1 ORDER BY uploaded_at LIMIT $2`, [cutoff, limit]);
    return { recordings: rows };
  });

  // IP camera recordings that have ended and still need their clip fetched from the NVR. The few seconds of wait lets the
  // NVR finish writing the end of the clip. A clip that failed 5 times is left for a person (the dashboard shows it).
  app.get('/clips-pending', async req => {
    const wait = Math.max(0, Number(req.query.wait_sec ?? 20));
    const limit = Math.min(Number(req.query.limit) || 20, 100);
    const cutoff = new Date(Date.now() - wait * 1000).toISOString();
    const { rows } = await query(
      `SELECT id, order_id, awb, warehouse, station, version, kind, started_at, ended_at FROM recordings
        WHERE source = 'ipcam' AND status = 'stopped' AND ended_at IS NOT NULL AND ended_at < $1 AND clip_attempts < 5
        ORDER BY ended_at LIMIT $2`, [cutoff, limit]);
    return { recordings: rows };
  });

  // The worker saved the clip on the archive drive: the recording is archived straight away (there is no cloud copy)
  app.post('/:id/clip-saved', {
    schema: { body: { type: 'object', required: ['archive_path', 'size', 'sha256'], properties: {
      archive_path: { type: 'string', maxLength: 500 }, size: { type: 'integer', minimum: 1 }, sha256: { type: 'string', minLength: 64, maxLength: 64 } } } }
  }, async (req, reply) => {
    const r = (await query('SELECT * FROM recordings WHERE id = $1', [Number(req.params.id)])).rows[0];
    if (!r) return err(reply, 404, 'NOT_FOUND', 'Recording not found');
    if (r.source !== 'ipcam') return err(reply, 409, 'BAD_STATE', 'Not a camera recording');
    if (!['stopped', 'archived'].includes(r.status)) return err(reply, 409, 'BAD_STATE', 'Recording is ' + r.status);
    await query("UPDATE recordings SET status = 'archived', archive_path = $2, file_size = $3, checksum = $4, uploaded_at = COALESCE(uploaded_at, now()), archived_at = COALESCE(archived_at, now()), clip_error = NULL WHERE id = $1",
      [r.id, req.body.archive_path, req.body.size, req.body.sha256]);
    return { ok: true };
  });

  app.post('/:id/clip-failed', { schema: { body: { type: 'object', properties: { error: { type: 'string', maxLength: 300 } } } } }, async (req, reply) => {
    const r = (await query('SELECT * FROM recordings WHERE id = $1', [Number(req.params.id)])).rows[0];
    if (!r || r.source !== 'ipcam' || r.status !== 'stopped') return err(reply, 409, 'BAD_STATE', 'Nothing to retry');
    await query('UPDATE recordings SET clip_attempts = clip_attempts + 1, clip_error = $2 WHERE id = $1', [r.id, String((req.body && req.body.error) || 'failed').slice(0, 300)]);
    return { ok: true };
  });

  // Worker copied + verified the file on disk
  app.post('/:id/archived', {
    schema: { body: { type: 'object', required: ['archive_path', 'size', 'sha256'], properties: {
      archive_path: { type: 'string', maxLength: 500 }, size: { type: 'integer', minimum: 1 }, sha256: { type: 'string', minLength: 64, maxLength: 64 } } } }
  }, async (req, reply) => {
    const r = (await query('SELECT * FROM recordings WHERE id = $1', [Number(req.params.id)])).rows[0];
    if (!r) return err(reply, 404, 'NOT_FOUND', 'Recording not found');
    if (!['in_r2', 'archived'].includes(r.status)) return err(reply, 409, 'BAD_STATE', 'Recording is ' + r.status);
    if (r.file_size && Number(r.file_size) !== req.body.size) return err(reply, 409, 'SIZE_MISMATCH', 'Archived size differs from the stored size');
    await query("UPDATE recordings SET status = 'archived', archive_path = $2, checksum = $3, archived_at = COALESCE(archived_at, now()) WHERE id = $1",
      [r.id, req.body.archive_path, req.body.sha256]);
    return { ok: true };
  });

  // Worker deleted the R2 copy
  app.post('/:id/r2-deleted', async (req, reply) => {
    const r = (await query('SELECT * FROM recordings WHERE id = $1', [Number(req.params.id)])).rows[0];
    if (!r) return err(reply, 404, 'NOT_FOUND', 'Recording not found');
    if (r.status !== 'archived' || !r.archive_path) return err(reply, 409, 'BAD_STATE', 'Not archived yet, refusing to forget the cloud copy');
    await query('UPDATE recordings SET r2_key = NULL WHERE id = $1', [r.id]);
    return { ok: true };
  });

  // Archived on disk but the R2 copy is still there (a delete failed last time): worker retries these
  app.get('/r2-cleanup', async () => {
    const { rows } = await query("SELECT id, r2_key FROM recordings WHERE status = 'archived' AND archive_path IS NOT NULL AND r2_key IS NOT NULL LIMIT 200");
    return { recordings: rows };
  });

  // Where is this video on the hard disk? (asked by the archive playback server)
  app.get('/:id', async (req, reply) => {
    const r = (await query('SELECT id, status, archive_path FROM recordings WHERE id = $1', [Number(req.params.id)])).rows[0];
    if (!r) return err(reply, 404, 'NOT_FOUND', 'Recording not found');
    return { id: r.id, status: r.status, archive_path: r.archive_path };
  });

  // Archived videos older than the retention period (default 60 days)
  app.get('/expired', async req => {
    const days = Math.max(1, Number(req.query.days ?? config.archive.retentionDays));
    const cutoff = new Date(Date.now() - days * 86400000).toISOString();
    const { rows } = await query(
      `SELECT id, order_id, awb, archive_path, archived_at FROM recordings
        WHERE status = 'archived' AND r2_key IS NULL AND archived_at < $1 ORDER BY archived_at LIMIT 200`, [cutoff]);
    return { recordings: rows };
  });

  // Worker removed the file from the hard disk
  app.post('/:id/expired', async (req, reply) => {
    const r = (await query('SELECT * FROM recordings WHERE id = $1', [Number(req.params.id)])).rows[0];
    if (!r || r.status !== 'archived') return err(reply, 409, 'BAD_STATE', 'Only archived recordings can expire');
    await query("UPDATE recordings SET status = 'expired' WHERE id = $1", [r.id]);
    return { ok: true };
  });
}
