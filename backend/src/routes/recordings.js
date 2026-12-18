import { query } from '../db.js';
import { config } from '../config.js';
import { signArchiveToken } from '../archive-token.js';
import { detectChannel } from '../channel.js';

const err = (reply, status, code, message, extra = {}) => reply.code(status).send({ error: { code, message, ...extra } });

const safe = s => String(s || '').replace(/[^A-Za-z0-9._-]/g, '');
const EXT = { 'video/mp4': 'mp4', 'video/webm': 'webm' };
const MAX_BYTES = 300 * 1024 * 1024;

// videos/BANGALORE/2026/12/07/RM1001_DEMO1001_20261207-234033_v1.mp4  (date in IST)
function buildKey(r, ext) {
  const ist = new Date(new Date(r.started_at).getTime() + 5.5 * 3600 * 1000).toISOString();   // IST wall clock
  const [d, tm] = ist.slice(0, 19).split('T');
  const [y, m, dd] = d.split('-');
  const stamp = d.replace(/-/g, '') + '-' + tm.replace(/:/g, '');
  return `videos/${safe(r.warehouse) || 'UNKNOWN'}/${y}/${m}/${dd}/${safe(r.order_id)}_${safe(r.awb)}_${stamp}_v${r.version}${r.kind === 'rto' ? '_rto' : ''}.${ext}`;
}

export default async function (app, opts) {
  const r2 = opts.r2;
  const noR2 = reply => r2.configured === false ? err(reply, 503, 'R2_NOT_CONFIGURED', 'Cloud storage is not set up yet. Ask the admin to add the storage keys.') : null;
  const auth = { preHandler: app.authenticate };

  // Start recording for an order (by AWB): packing it, or unpacking it when it comes back (kind 'rto')
  app.post('/start', {
    ...auth,
    schema: { body: { type: 'object', required: ['awb'], additionalProperties: false, properties: {
      awb: { type: 'string', maxLength: 80 }, station: { type: 'string', maxLength: 20 }, confirm_repack: { type: 'boolean' }, kind: { type: 'string', enum: ['pack', 'rto'] }, source: { type: 'string', enum: ['phone', 'ipcam'] } } } }
  }, async (req, reply) => {
    const u = req.user;
    const awb = req.body.awb.trim();
    const kind = req.body.kind || 'pack';
    const source = req.body.source || 'phone';
    if (source === 'ipcam' && !req.body.station) return err(reply, 400, 'VALIDATION_ERROR', 'Choose the packing station (it tells which camera to use)');
    const order = (await query('SELECT * FROM orders WHERE UPPER(awb) = UPPER($1)', [awb])).rows[0];
    if (!order) return err(reply, 404, 'ORDER_NOT_LOADED', 'Look up the order first');
    if (kind === 'pack' && order.warehouse && u.warehouse && order.warehouse !== u.warehouse && u.role !== 'admin') {
      return err(reply, 409, 'WRONG_WAREHOUSE', `This order belongs to ${order.warehouse}, you are logged in at ${u.warehouse}`);
    }
    // The three checks are independent, so ask the database once, in parallel (each round trip costs time on a slow link).
    const [activeQ, mineQ, prevQ] = await Promise.all([
      query("SELECT id, user_id, employee_name, station, kind FROM recordings WHERE awb = $1 AND status = 'recording'", [order.awb]),
      query("SELECT id, awb FROM recordings WHERE user_id = $1 AND status = 'recording'", [u.id]),
      query("SELECT COUNT(*) AS n FROM recordings WHERE awb = $1 AND kind = $2 AND status <> 'failed'", [order.awb, kind])
    ]);
    const active = activeQ.rows[0];
    // Another packer is recording this parcel: refuse.
    if (active && active.user_id !== u.id) return err(reply, 409, 'ALREADY_RECORDING', `Already being recorded by ${active.employee_name} at ${active.station || 'another station'}`, { recording_id: active.id });
    // A packer starting a new parcel has finished the old one: a recording of theirs still marked "recording" is left over
    // (page reloaded, phone slept, or the stop never arrived). Close it so it does not block them. A video still saved on
    // their phone can still be uploaded to it later.
    let prevCount = Number(prevQ.rows[0].n);
    if (mineQ.rows.length || active) {
      await query("UPDATE recordings SET status = 'failed', ended_at = COALESCE(ended_at, now()) WHERE user_id = $1 AND status = 'recording'", [u.id]);
      await query('INSERT INTO audit_log (user_id, action, detail) VALUES ($1,$2,$3)', [u.id, 'closed_stale_recording', `recording ${mineQ.rows[0]?.id ?? active.id} left open`]).catch(() => {});
      if (active && active.kind === kind) prevCount -= 1;             // the closed one was on this same parcel and no longer counts as a pack
    }
    const prev = Math.max(0, prevCount);
    if (prev > 0 && !req.body.confirm_repack) {
      return err(reply, 409, 'ALREADY_PACKED', kind === 'rto' ? `This parcel already has ${prev} RTO video(s). Record again?` : `This order already has ${prev} recording(s). Pack again?`, { previous: prev });
    }
    // What the parcel holds. For a return this is what was packed, even if the order changed in the OMS since.
    const packed = kind === 'rto' ? (await query(
      "SELECT id, items, employee_name, started_at FROM recordings WHERE awb = $1 AND kind = 'pack' AND status <> 'failed' ORDER BY id DESC LIMIT 1", [order.awb])).rows[0] : null;
    const items = (packed && packed.items && packed.items.length ? packed.items : order.items || []).map(i => ({ sku: i.sku, name: i.name, qty: i.qty }));
    const row = (await query(
      `INSERT INTO recordings (order_id, awb, user_id, employee_name, warehouse, station, version, kind, items, source)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id, version, started_at`,
      [order.order_id, order.awb, u.id, u.name, (kind === 'pack' && order.warehouse) || u.warehouse, req.body.station || null, prev + 1, kind, JSON.stringify(items), source])).rows[0];
    return reply.code(201).send({ recording: { ...row, kind, source, awb: order.awb, order_id: order.order_id, items,
      packed: packed ? { id: packed.id, employee_name: packed.employee_name, started_at: packed.started_at } : null } });
  });

  // What the unpacker found in a returned parcel. The server works out whether it is a problem.
  app.post('/:id/rto-result', {
    ...auth,
    schema: { body: { type: 'object', required: ['package', 'items'], additionalProperties: false, properties: {
      package: { type: 'string', enum: ['sealed', 'tampered'] },
      contents_ok: { type: 'boolean' },          // only used when the order has no item list
      note: { type: 'string', maxLength: 300 },
      items: { type: 'array', maxItems: 100, items: { type: 'object', required: ['received', 'condition'], additionalProperties: false, properties: {
        received: { type: 'integer', minimum: 0, maximum: 999 }, condition: { type: 'string', enum: ['good', 'damaged', 'wrong'] } } } } } } }
  }, async (req, reply) => {
    const r = await mine(req, reply); if (!r) return;
    if (r.kind !== 'rto') return err(reply, 409, 'NOT_RTO', 'This is not an RTO recording');
    if (r.status === 'failed') return err(reply, 409, 'BAD_STATE', 'This recording was cancelled. Record the parcel again.', { status: r.status });
    const sent = r.items || [];
    if (req.body.items.length !== sent.length) return err(reply, 400, 'VALIDATION_ERROR', 'Check every item of the order');
    const items = sent.map((i, n) => ({ sku: i.sku, name: i.name, sent: i.qty, received: req.body.items[n].received, condition: req.body.items[n].condition }));
    const bad = req.body.package === 'tampered' || items.some(i => i.received !== i.sent || i.condition !== 'good') || (!sent.length && req.body.contents_ok !== true);
    const result = { package: req.body.package, items, note: String(req.body.note || '').trim() };
    if (!sent.length) result.contents_ok = req.body.contents_ok === true;
    const outcome = bad ? 'problem' : 'ok';
    await query('UPDATE recordings SET rto_result = $2, rto_outcome = $3 WHERE id = $1', [r.id, JSON.stringify(result), outcome]);
    await query('INSERT INTO audit_log (user_id, action, detail) VALUES ($1,$2,$3)', [req.user.id, 'rto_result', `recording ${r.id} (${r.awb}) ${outcome}`]).catch(() => {});
    return { ok: true, outcome };
  });

  // Stop (second scan). The phone sends the real end time so late/retried stops stay accurate.
  app.post('/:id/stop', {
    ...auth,
    schema: { body: { type: 'object', properties: { ended_at: { type: 'string', maxLength: 40 } } } }
  }, async (req, reply) => {
    const id = Number(req.params.id);
    const r = (await query('SELECT * FROM recordings WHERE id = $1', [id])).rows[0];
    if (!r) return err(reply, 404, 'NOT_FOUND', 'Recording not found');
    if (r.user_id !== req.user.id && req.user.role !== 'admin') return err(reply, 403, 'FORBIDDEN', 'Not your recording');
    if (r.status !== 'recording') return err(reply, 409, 'NOT_RECORDING', 'Recording already ended', { status: r.status });
    const started = new Date(r.started_at).getTime();
    let end = Date.parse(req.body && req.body.ended_at);
    // accept the phone's time only if it is sane: not before the start, not in the future
    if (!Number.isFinite(end) || end < started || end > Date.now() + 60000) end = Date.now();
    const secs = Math.round((end - started) / 1000);
    await query("UPDATE recordings SET status = 'stopped', ended_at = $3, duration_sec = $2 WHERE id = $1", [id, secs, new Date(end).toISOString()]);
    return { recording: { id, status: 'stopped', duration_sec: secs } };
  });

  // Packer's own unfinished recording (after a crash / reload)
  app.get('/active', auth, async req => {
    const { rows } = await query(
      "SELECT id, awb, order_id, started_at, source, kind FROM recordings WHERE user_id = $1 AND status = 'recording' ORDER BY id DESC", [req.user.id]);
    return { recordings: rows };
  });

  // Abandon a recording that can't be saved (camera failure etc.)
  app.post('/:id/fail', auth, async (req, reply) => {
    const id = Number(req.params.id);
    const r = (await query('SELECT * FROM recordings WHERE id = $1', [id])).rows[0];
    if (!r) return err(reply, 404, 'NOT_FOUND', 'Recording not found');
    if (r.user_id !== req.user.id && req.user.role !== 'admin') return err(reply, 403, 'FORBIDDEN', 'Not your recording');
    await query("UPDATE recordings SET status = 'failed', ended_at = COALESCE(ended_at, now()) WHERE id = $1 AND status IN ('recording','stopped')", [id]);
    return { ok: true };
  });

  // Admin deletes a video. In cloud storage: the file is removed and the record is marked expired (the record stays, so the
  // history and the audit trail are kept). Already on the archive drive: the record is marked expired and the file there is left
  // for the normal 60-day cleanup. Anything else (never uploaded) is just marked failed.
  app.delete('/:id', { preHandler: [app.authenticate, app.requireRole('admin')] }, async (req, reply) => {
    const id = Number(req.params.id);
    const r = (await query('SELECT id, status, awb, r2_key FROM recordings WHERE id = $1', [id])).rows[0];
    if (!r) return err(reply, 404, 'NOT_FOUND', 'Recording not found');
    if (r.status === 'expired') return err(reply, 409, 'BAD_STATE', 'This video is already deleted');
    if (r.r2_key && ['in_r2', 'uploading'].includes(r.status)) {
      if (noR2(reply)) return;
      try { await r2.remove(r.r2_key); } catch (e) { req.log.warn({ msg: e.message }, 'r2 delete failed'); return err(reply, 502, 'R2_ERROR', 'Could not delete the file from cloud storage. Try again.'); }
    }
    const next = ['in_r2', 'archived'].includes(r.status) ? 'expired' : 'failed';
    await query('UPDATE recordings SET status = $2, resolved_at = now() WHERE id = $1', [id, next]);
    await query('INSERT INTO audit_log (user_id, action, detail) VALUES ($1,$2,$3)', [req.user.id, 'delete_recording', `recording ${id} (${r.awb}) was ${r.status}`]).catch(() => {});
    return { ok: true, status: next };
  });

  // Admin clears a stuck / failed entry from "Needs attention". A recording that never finished is marked failed first.
  // Videos already in the cloud or archive are not touched.
  app.post('/:id/resolve', { preHandler: [app.authenticate, app.requireRole('admin')] }, async (req, reply) => {
    const id = Number(req.params.id);
    const r = (await query('SELECT id, status, awb FROM recordings WHERE id = $1', [id])).rows[0];
    if (!r) return err(reply, 404, 'NOT_FOUND', 'Recording not found');
    if (!['recording', 'stopped', 'uploading', 'failed'].includes(r.status)) return err(reply, 409, 'BAD_STATE', 'This recording is fine, nothing to clear', { status: r.status });
    await query("UPDATE recordings SET status = 'failed', ended_at = COALESCE(ended_at, now()), resolved_at = now() WHERE id = $1", [id]);
    await query('INSERT INTO audit_log (user_id, action, detail) VALUES ($1,$2,$3)', [req.user.id, 'resolve_recording', `recording ${id} (${r.awb}) was ${r.status}`]).catch(() => {});
    return { ok: true };
  });

  const mine = async (req, reply) => {
    const r = (await query('SELECT * FROM recordings WHERE id = $1', [Number(req.params.id)])).rows[0];
    if (!r) { err(reply, 404, 'NOT_FOUND', 'Recording not found'); return null; }
    if (r.user_id !== req.user.id && req.user.role !== 'admin') { err(reply, 403, 'FORBIDDEN', 'Not your recording'); return null; }
    return r;
  };

  // Step 1 of upload: get a short-lived URL the phone PUTs the video to.
  app.post('/:id/upload-url', {
    ...auth,
    schema: { body: { type: 'object', required: ['content_type', 'size'], properties: {
      content_type: { type: 'string', maxLength: 60 }, size: { type: 'integer', minimum: 1 } } } }
  }, async (req, reply) => {
    if (noR2(reply)) return;
    const r = await mine(req, reply); if (!r) return;
    if (r.source === 'ipcam') return err(reply, 409, 'IPCAM', 'This video comes from the station camera, nothing to upload from the phone');
    const type = req.body.content_type.split(';')[0].trim().toLowerCase();
    if (!EXT[type]) return err(reply, 400, 'VALIDATION_ERROR', 'Only mp4 or webm video is accepted');
    if (req.body.size > MAX_BYTES) return err(reply, 400, 'TOO_LARGE', 'Video is too large');
    if (!['stopped', 'uploading', 'failed'].includes(r.status)) {
      return err(reply, 409, 'BAD_STATE', r.status === 'recording' ? 'Stop the recording first' : 'Already uploaded', { status: r.status });
    }
    const key = r.r2_key || buildKey(r, EXT[type]);
    const url = await r2.presignPut(key, type);
    await query("UPDATE recordings SET r2_key = $2, status = 'uploading' WHERE id = $1", [r.id, key]);
    return { url, key, content_type: type, expires_in: 900 };
  });

  // Step 2: phone says it finished; we check R2 really has the file with the right size.
  app.post('/:id/uploaded', {
    ...auth,
    schema: { body: { type: 'object', required: ['size'], properties: { size: { type: 'integer', minimum: 1 }, checksum: { type: 'string', maxLength: 128 } } } }
  }, async (req, reply) => {
    if (noR2(reply)) return;
    const r = await mine(req, reply); if (!r) return;
    if (r.status === 'in_r2') return { recording: { id: r.id, status: 'in_r2' } };      // idempotent retry
    if (r.status !== 'uploading' || !r.r2_key) return err(reply, 409, 'BAD_STATE', 'No upload in progress', { status: r.status });
    const head = await r2.head(r.r2_key);
    if (!head) return err(reply, 409, 'UPLOAD_MISSING', 'The video did not reach storage. Try again.');
    if (head.size !== req.body.size) return err(reply, 409, 'SIZE_MISMATCH', `Stored ${head.size} bytes but expected ${req.body.size}. Try again.`);
    await query("UPDATE recordings SET status = 'in_r2', file_size = $2, checksum = $3, uploaded_at = now() WHERE id = $1", [r.id, head.size, req.body.checksum || null]);
    return { recording: { id: r.id, status: 'in_r2', file_size: head.size } };
  });

  // Signed link to watch a video. Packers: own videos. Admin / viewer: all.
  app.get('/:id/play', auth, async (req, reply) => {
    const r = (await query('SELECT * FROM recordings WHERE id = $1', [Number(req.params.id)])).rows[0];
    if (!r) return err(reply, 404, 'NOT_FOUND', 'Recording not found');
    if (!['admin', 'viewer'].includes(req.user.role) && r.user_id !== req.user.id) return err(reply, 403, 'FORBIDDEN', 'Not allowed');
    let url, expires = 600;
    if (r.r2_key && ['in_r2', 'archived'].includes(r.status)) {
      if (noR2(reply)) return;
      url = await r2.presignGet(r.r2_key, r.r2_key.split('/').pop());
    } else if (r.status === 'archived' && r.archive_path) {
      // Only on the hard-disk PC: a signed link to the archive playback server.
      if (!config.archive.playBaseUrl || !config.archive.playSecret) return err(reply, 503, 'ARCHIVE_OFFLINE', 'The archive drive is not connected for playback');
      const exp = Math.floor(Date.now() / 1000) + expires;
      url = `${config.archive.playBaseUrl}/v/${r.id}?exp=${exp}&sig=${signArchiveToken(config.archive.playSecret, r.id, exp)}`;
    } else if (r.status === 'expired') return err(reply, 410, 'EXPIRED', 'This video passed the retention period and was deleted');
    else return err(reply, 409, 'NOT_READY', 'Video is not uploaded yet', { status: r.status });
    await query('INSERT INTO audit_log (user_id, action, detail) VALUES ($1, $2, $3)', [req.user.id, 'view_video', String(r.id)]);
    return { url, expires_in: 600 };
  });

  // Storage overview for the admin: how close R2 is to its free limit
  app.get('/stats', { preHandler: [app.authenticate, app.requireRole('admin', 'viewer')] }, async () => {
    const { rows } = await query("SELECT status, COUNT(*) AS n, COALESCE(SUM(file_size), 0) AS bytes FROM recordings GROUP BY status");
    const by = Object.fromEntries(rows.map(r => [r.status, { count: Number(r.n), bytes: Number(r.bytes) }]));
    const inR2 = (by.in_r2?.bytes || 0) + (by.uploading?.bytes || 0);
    return { by_status: by, r2_bytes_in_use: inR2, r2_free_limit_bytes: 10 * 1024 ** 3, r2_percent_of_free_limit: Math.round(inR2 / (10 * 1024 ** 3) * 1000) / 10 };
  });

  // ---- search / list ----
  const STAFF = ['admin', 'viewer'];
  const istStart = d => /^\d{4}-\d{2}-\d{2}$/.test(d || '') ? new Date(d + 'T00:00:00+05:30').toISOString() : null;
  const istDayKey = iso => new Date(new Date(iso).getTime() + 5.5 * 3600000).toISOString().slice(0, 10);

  // Build the WHERE clause shared by the list and the CSV export.
  function filters(req) {
    const q = String(req.query.q || '').trim().replace(/^#/, '').toUpperCase();
    const where = [], params = [];
    const add = (sql, v) => { params.push(v); where.push(sql.replace('?', '$' + params.length)); };
    if (q) { params.push('%' + q + '%'); where.push(`(UPPER(awb) LIKE $${params.length} OR UPPER(order_id) LIKE $${params.length})`); }
    if (!STAFF.includes(req.user.role)) add('user_id = ?', req.user.id);
    if (req.query.status) add('status = ?', String(req.query.status));
    if (req.query.kind) add('kind = ?', String(req.query.kind));
    if (req.query.source) add('source = ?', String(req.query.source));
    if (req.query.outcome) add('rto_outcome = ?', String(req.query.outcome));
    if (req.query.warehouse) add('warehouse = ?', String(req.query.warehouse).toUpperCase());
    if (req.query.employee) add('UPPER(employee_name) LIKE ?', '%' + String(req.query.employee).toUpperCase() + '%');
    const from = istStart(req.query.from);
    if (from) add('started_at >= ?', from);
    const to = istStart(req.query.to);
    if (to) add('started_at < ?', new Date(new Date(to).getTime() + 86400000).toISOString());   // the "to" day is included
    return { where: where.length ? 'WHERE ' + where.join(' AND ') : '', params };
  }

  app.get('/', auth, async req => {
    const limit = Math.min(Number(req.query.limit) || 30, 100);
    const offset = Math.max(Number(req.query.offset) || 0, 0);
    const { where, params } = filters(req);
    const { rows } = await query(
      `SELECT id, order_id, awb, employee_name, warehouse, station, version, started_at, ended_at, duration_sec, file_size, status,
              (archive_path IS NOT NULL) AS archived, kind, rto_outcome, rto_result, source, clip_error
         FROM recordings ${where} ORDER BY started_at DESC, id DESC LIMIT ${limit + 1} OFFSET ${offset}`, params);
    return { recordings: rows.slice(0, limit), has_more: rows.length > limit };
  });

  // A packer's own numbers: parcels packed, by channel, average pack time. Failed / unfinished recordings do not count.
  app.get('/my-stats', auth, async req => {
    const days = Math.min(Math.max(Number(req.query.days) || 7, 1), 60);
    const since = new Date(Date.now() - (days + 1) * 86400000).toISOString();
    const rows = (await query(
      `SELECT r.started_at, r.duration_sec, r.user_id, o.order_id AS o_order_id, o.source, o.channel, o.total_qty
         FROM recordings r LEFT JOIN orders o ON UPPER(o.awb) = UPPER(r.awb)
        WHERE r.started_at >= $1 AND r.kind = 'pack' AND r.status NOT IN ('failed', 'recording')`, [since])).rows;
    const today = istDayKey(new Date().toISOString());
    const cutoff = istDayKey(new Date(Date.now() - (days - 1) * 86400000).toISOString());
    const inWin = rows.filter(r => istDayKey(r.started_at) >= cutoff);
    const mine = inWin.filter(r => r.user_id === req.user.id);
    const avg = list => { const d = list.filter(r => r.duration_sec > 0); return d.length ? Math.round(d.reduce((s, r) => s + r.duration_sec, 0) / d.length) : 0; };

    const byChannel = {}, byDay = {};
    for (const r of mine) {
      const ch = detectChannel({ source: r.source, channel: r.channel, order_id: r.o_order_id });
      (byChannel[ch] ||= []).push(r);
      const d = istDayKey(r.started_at); byDay[d] = (byDay[d] || 0) + 1;
    }
    const times = mine.map(r => r.duration_sec).filter(s => s > 0);
    return {
      days,
      today: byDay[today] || 0,
      total: mine.length,
      avg_duration_sec: avg(mine),
      fastest_sec: times.length ? Math.min(...times) : 0,
      team_avg_duration_sec: avg(inWin),
      by_channel: Object.entries(byChannel).map(([channel, l]) => ({ channel, count: l.length, avg_duration_sec: avg(l) })).sort((a, b) => b.count - a.count),
      by_day: Object.entries(byDay).sort((a, b) => b[0].localeCompare(a[0])).map(([day, count]) => ({ day, count }))
    };
  });

  // Everything the admin dashboard needs in one call. Days are Indian calendar days.
  app.get('/summary', { preHandler: [app.authenticate, app.requireRole(...STAFF)] }, async req => {
    const days = Math.min(Math.max(Number(req.query.days) || 14, 1), 60);
    const since = new Date(Date.now() - (days + 1) * 86400000).toISOString();
    const rows = (await query(
      'SELECT id, order_id, awb, employee_name, warehouse, status, started_at, duration_sec, file_size, resolved_at, kind FROM recordings WHERE started_at >= $1', [since])).rows;
    const today = istDayKey(new Date().toISOString());
    const cutoff = istDayKey(new Date(Date.now() - (days - 1) * 86400000).toISOString());
    const inWindow = rows.filter(r => r.kind === 'pack' && istDayKey(r.started_at) >= cutoff);   // packing numbers only

    const byDay = {}, byEmp = {}, byWh = {}, byStatus = {};
    let durSum = 0, durN = 0;
    for (const r of inWindow) {
      const d = istDayKey(r.started_at);
      byDay[d] = (byDay[d] || 0) + 1;
      const e = byEmp[r.employee_name || '?'] ||= { count: 0, dur: 0, n: 0 };
      e.count++;
      if (r.duration_sec) { e.dur += r.duration_sec; e.n++; durSum += r.duration_sec; durN++; }
      byWh[r.warehouse || '-'] = (byWh[r.warehouse || '-'] || 0) + 1;
      byStatus[r.status] = (byStatus[r.status] || 0) + 1;
    }
    // Problems that need a person: stuck recordings, videos that never reached the cloud
    const now = Date.now();
    const attention = rows.filter(r => !r.resolved_at && (
      (r.status === 'recording' && now - new Date(r.started_at).getTime() > 30 * 60000) ||
      (['stopped', 'uploading'].includes(r.status) && now - new Date(r.started_at).getTime() > 3600000) ||
      r.status === 'failed'))
      .sort((a, b) => new Date(b.started_at) - new Date(a.started_at)).slice(0, 25)
      .map(r => ({ id: r.id, order_id: r.order_id, awb: r.awb, employee_name: r.employee_name, status: r.status, started_at: r.started_at }));

    return {
      days,
      total: inWindow.length,
      today: byDay[today] || 0,
      avg_duration_sec: durN ? Math.round(durSum / durN) : 0,
      waiting_upload: (byStatus.stopped || 0) + (byStatus.uploading || 0),
      recording_now: byStatus.recording || 0,
      failed: byStatus.failed || 0,
      by_status: byStatus,
      by_day: Object.entries(byDay).sort((a, b) => b[0].localeCompare(a[0])).map(([day, count]) => ({ day, count })),
      by_employee: Object.entries(byEmp).sort((a, b) => b[1].count - a[1].count).slice(0, 20)
        .map(([name, v]) => ({ name, count: v.count, avg_duration_sec: v.n ? Math.round(v.dur / v.n) : 0 })),
      by_warehouse: Object.entries(byWh).map(([warehouse, count]) => ({ warehouse, count })),
      attention
    };
  });

  // CSV for the admin (same filters as the list). Records only, no video links.
  app.get('/export.csv', { preHandler: [app.authenticate, app.requireRole('admin')] }, async (req, reply) => {
    const { where, params } = filters(req);
    const { rows } = await query(
      `SELECT order_id, awb, employee_name, warehouse, station, version, started_at, ended_at, duration_sec, file_size, status, r2_key, archive_path, kind, rto_outcome, rto_result
         FROM recordings ${where} ORDER BY started_at DESC LIMIT 50000`, params);
    const cols = ['order_id', 'awb', 'employee_name', 'warehouse', 'station', 'version', 'started_at', 'ended_at', 'duration_sec', 'file_size', 'status', 'r2_key', 'archive_path', 'kind', 'rto_outcome', 'rto_package', 'rto_items', 'rto_note'];
    for (const r of rows) {
      const x = r.rto_result;
      if (x) Object.assign(r, { rto_package: x.package, rto_note: x.note, rto_items: x.items.map(i => `${i.sku}: ${i.received}/${i.sent} ${i.condition}`).join('; ') });
    }
    // quote every cell and neutralise spreadsheet formulas (=, +, -, @)
    const cell = v => { let s = v == null ? '' : v instanceof Date ? v.toISOString() : String(v); if (/^[=+\-@]/.test(s)) s = "'" + s; return '"' + s.replace(/"/g, '""') + '"'; };
    const csv = [cols.join(',')].concat(rows.map(r => cols.map(c => cell(r[c])).join(','))).join('\n');
    await query('INSERT INTO audit_log (user_id, action, detail) VALUES ($1, $2, $3)', [req.user.id, 'export_csv', String(rows.length)]);
    return reply.type('text/csv').header('Content-Disposition', 'attachment; filename="pokonut_recordings.csv"').send(csv);
  });
}
