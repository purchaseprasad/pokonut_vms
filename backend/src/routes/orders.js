import { query } from '../db.js';
import { config, kwikshipConfigured } from '../config.js';
import * as kwik from '../kwikship.js';

export default async function (app, opts) {
  const lookup = opts.lookup || kwik.lookup;

  app.get('/lookup/:code', { preHandler: app.authenticate }, async (req, reply) => {
    const code = req.params.code.trim();
    if (!code || code.length > 80) return reply.code(400).send({ error: { code: 'VALIDATION_ERROR', message: 'Invalid code' } });

    // 1. Fresh cache hit (by AWB or order id)
    const cached = (await query(
      'SELECT * FROM orders WHERE UPPER(awb) = UPPER($1) OR UPPER(order_id) = UPPER($1) ORDER BY synced_at DESC LIMIT 1', [code])).rows[0];
    const fresh = cached && (Date.now() - new Date(cached.synced_at).getTime()) < config.kwikship.cacheMinutes * 60000;
    if (fresh) return { order: shape(cached), source: 'cache' };

    if (!opts.lookup && !kwikshipConfigured()) {
      return reply.code(503).send({ error: { code: 'KWIKSHIP_NOT_CONFIGURED', message: 'KwikShip is not set up yet. Ask the admin to add the KwikShip keys.' } });
    }
    // 2. Ask KwikShip; on failure fall back to a stale cached copy
    try {
      const o = await lookup(code);
      if (!o) return reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'No order found for ' + code } });
      if (!o.awb) return reply.code(409).send({ error: { code: 'NO_AWB', message: 'Order ' + o.order_id + ' has no AWB yet' } });
      // A shipment-only match (no SKUs) is cached for ~2 minutes so the full order replaces it as soon as it appears.
      const keepMs = o.items_unavailable ? 2 * 60000 : config.kwikship.cacheMinutes * 60000;
      const syncedAt = new Date(Date.now() - (config.kwikship.cacheMinutes * 60000 - keepMs));
      await query(
        `INSERT INTO orders (awb, order_id, warehouse, items, total_qty, status, synced_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7)
         ON CONFLICT (awb) DO UPDATE SET order_id=$2, warehouse=$3, items=$4, total_qty=$5, status=$6, synced_at=$7`,
        [o.awb, o.order_id, o.warehouse, JSON.stringify(o.items), o.total_qty, o.status, syncedAt]);
      return { order: o, source: 'kwikship' };
    } catch (e) {
      if (cached) return { order: shape(cached), source: 'stale-cache' };
      req.log.warn({ code: e.code, status: e.status }, 'kwikship lookup failed');
      const unauth = e.status === 401 || e.status === 403;
      return reply.code(502).send({ error: { code: 'KWIKSHIP_ERROR', message: unauth ? 'KwikShip rejected our credentials. Ask admin to check the API keys.' : 'Could not reach KwikShip. Try again.' } });
    }
  });
}

function shape(r) {
  const none = !(r.items || []).length;
  return { awb: r.awb, order_id: r.order_id, warehouse: r.warehouse, status: r.status, items: r.items, total_qty: r.total_qty, ...(none ? { items_unavailable: true } : {}) };
}
