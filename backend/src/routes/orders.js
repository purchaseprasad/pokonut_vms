import { query } from '../db.js';
import { config, omsConfigured } from '../config.js';
import * as orderSource from '../oms.js';

const saveOrder = (o, syncedAt = new Date()) => query(
  `INSERT INTO orders (awb, order_id, warehouse, items, total_qty, status, synced_at, channel, source)
   VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
   ON CONFLICT (awb) DO UPDATE SET order_id=$2, warehouse=$3, items=$4, total_qty=$5, status=$6, synced_at=$7, channel=$8, source=$9`,
  [o.awb, o.order_id, o.warehouse, JSON.stringify(o.items), o.total_qty, o.status, syncedAt, o.channel || null, o.source || 'oms']);

export default async function (app, opts) {
  const lookup = opts.lookup || orderSource.lookup;

  // Order search for the Orders tab: what is in an order, with price and quantity. Matches Order ID, AWB, SKU or product name.
  // Orders not seen before are fetched from the OMS when the text looks like an exact ID. Customer details are never returned.
  app.get('/search', { preHandler: app.authenticate, schema: { querystring: { type: 'object', properties: { q: { type: 'string', maxLength: 80 } } } } }, async (req, reply) => {
    const q = String(req.query.q || '').trim();
    if (q.length < 2) return reply.code(400).send({ error: { code: 'VALIDATION_ERROR', message: 'Type at least 2 characters' } });
    const like = '%' + q.replace(/[\\%_]/g, m => '\\' + m) + '%';
    const mine = req.user.role === 'admin' || !req.user.warehouse ? '' : ' AND (warehouse = $2 OR warehouse IS NULL)';
    const args = req.user.role === 'admin' || !req.user.warehouse ? [like] : [like, req.user.warehouse];
    const run = where => query(`SELECT * FROM orders WHERE (${where})${mine} ORDER BY synced_at DESC LIMIT 30`, args).then(r => r.rows);

    let rows = await run('awb ILIKE $1 OR order_id ILIKE $1');
    try { // SKU / product name live inside the items JSON
      const more = await run('CAST(items AS TEXT) ILIKE $1');
      const seen = new Set(rows.map(r => r.awb));
      rows = rows.concat(more.filter(r => !seen.has(r.awb))).slice(0, 30);
    } catch (e) { req.log.warn('item search failed: ' + e.message); }

    let fetched = false;
    // Ask the OMS when nothing was found, or when the saved copy has no items yet. A saved copy with items is used as is.
    const noItems = rows.filter(r => r.source !== 'flipkart' && !(r.items || []).length);
    if ((!rows.length || (noItems.length && rows.length === noItems.length)) && !/\s/.test(q) && (opts.lookup || omsConfigured())) {
      try {
        const o = await lookup(q);
        if (o && o.awb && !(mine && o.warehouse && o.warehouse !== req.user.warehouse)) {
          if (!o.items_unavailable) await saveOrder(o);
          const fresh = { ...o, source: 'oms' };
          rows = rows.length ? rows.map(r => String(r.awb).toUpperCase() === String(o.awb).toUpperCase() ? fresh : r) : [fresh];
          fetched = true;
        }
      } catch (e) { req.log.warn({ code: e.code, status: e.status }, 'order search failed'); }
    }
    return { orders: rows.map(r => ({ ...shape(r), total_amount: amount(r.items), source: r.source || 'oms' })), fetched };
  });

  app.get('/lookup/:code', { preHandler: app.authenticate }, async (req, reply) => {
    const code = req.params.code.trim();
    if (!code || code.length > 80) return reply.code(400).send({ error: { code: 'VALIDATION_ERROR', message: 'Invalid code' } });

    // 1. Fresh cache hit (by AWB or order id)
    const cached = (await query(
      'SELECT * FROM orders WHERE UPPER(awb) = UPPER($1) OR UPPER(order_id) = UPPER($1) ORDER BY synced_at DESC LIMIT 1', [code])).rows[0];
    // Uploaded Flipkart orders never expire (the OMS does not know them); OMS copies expire after the cache time.
    const fresh = cached && (cached.source === 'flipkart' || (Date.now() - new Date(cached.synced_at).getTime()) < config.orderCacheMinutes * 60000);
    // A returned parcel is often no longer "packable" in the OMS, so the copy saved when it was packed is enough.
    if (cached && (fresh || req.query.purpose === 'rto')) return { order: shape(cached), source: 'cache' };

    if (!opts.lookup && !omsConfigured()) {
      return reply.code(503).send({ error: { code: 'ORDERS_NOT_CONFIGURED', message: 'The order system (OMS) is not set up yet. Ask the admin to add the OMS address and key.' } });
    }
    // 2. Ask the OMS; on failure fall back to a stale cached copy
    try {
      const o = await lookup(code);
      if (!o) return reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'No order found for ' + code } });
      if (!o.awb) return reply.code(409).send({ error: { code: 'NO_AWB', message: 'Order ' + o.order_id + ' has no AWB yet' } });
      // A shipment-only match (no SKUs) is cached for ~2 minutes so the full order replaces it as soon as it appears.
      const keepMs = o.items_unavailable ? 2 * 60000 : config.orderCacheMinutes * 60000;
      const syncedAt = new Date(Date.now() - (config.orderCacheMinutes * 60000 - keepMs));
      await saveOrder(o, syncedAt);
      return { order: o, source: 'oms' };
    } catch (e) {
      if (cached) return { order: shape(cached), source: 'stale-cache' };
      req.log.warn({ code: e.code, status: e.status }, 'order lookup failed');
      if (e.status === 400) return reply.code(400).send({ error: { code: 'NOT_AN_AWB', message: code + ' is not an AWB or Order ID. Scan the long barcode on the label.' } });
      if (e.status === 409) return reply.code(409).send({ error: { code: e.code || 'NOT_ELIGIBLE', message: e.message } });
      const unauth = e.status === 401 || e.status === 403;
      return reply.code(502).send({ error: { code: 'ORDERS_ERROR', message: unauth ? 'The order system rejected our credentials. Ask admin to check the OMS key.' : 'Could not reach the order system. Try again.' } });
    }
  });
}

// Flipkart orders: an admin uploads the Flipkart "orders" sheet (read in the browser) so packers can scan the
// Tracking ID. Rows with the same Tracking ID become one order with several items. No customer data is accepted.
export async function flipkartRoutes(app) {
  const admin = { preHandler: [app.authenticate, app.requireRole('admin')] };
  const clean = v => String(v ?? '').trim().replace(/^'+/, '').trim();

  app.post('/import-flipkart', {
    ...admin,
    bodyLimit: 8 * 1024 * 1024,
    schema: {
      body: {
        type: 'object', required: ['warehouse', 'rows'],
        properties: {
          warehouse: { type: 'string', enum: ['BANGALORE', 'PINJORE'] },
          rows: {
            type: 'array', minItems: 1, maxItems: 20000,
            items: {
              type: 'object',
              properties: {
                order_id: { type: 'string', maxLength: 80 }, awb: { type: 'string', maxLength: 80 }, status: { type: 'string', maxLength: 60 },
                sku: { type: 'string', maxLength: 120 }, name: { type: 'string', maxLength: 300 }, qty: { type: ['number', 'string'] },
                price: { type: ['number', 'string'] }
              }
            }
          }
        }
      }
    }
  }, async (req, reply) => {
    const { warehouse, rows } = req.body;
    const orders = new Map();
    let skipped = 0; const problems = [];
    rows.forEach((r, i) => {
      const awb = clean(r.awb), order_id = clean(r.order_id), sku = clean(r.sku), name = clean(r.name);
      const qty = Math.max(1, Math.round(Number(r.qty)) || 1);
      if (!awb || !order_id || (!sku && !name)) { skipped++; if (problems.length < 5) problems.push(`Row ${i + 2}: ${!awb ? 'no Tracking ID' : !order_id ? 'no Order Id' : 'no SKU or product'}`); return; }
      const key = awb.toUpperCase();
      const o = orders.get(key) || { awb, order_id, status: clean(r.status), items: [] };
      const price = Math.max(0, Number(String(r.price ?? '').replace(/[^0-9.]/g, '')) || 0);   // optional: per-unit selling price
      const same = o.items.find(x => x.sku === sku && x.name === (name || sku));
      if (same) { same.qty += qty; if (!same.price) same.price = price; } else o.items.push({ sku: sku || '-', name: name || sku, qty, price });
      orders.set(key, o);
    });
    if (!orders.size) return reply.code(400).send({ error: { code: 'NOTHING_TO_IMPORT', message: 'No usable rows. Each row needs a Tracking ID, an Order Id and a SKU or product.', problems } });

    let created = 0, updated = 0;
    for (const o of orders.values()) {
      const total = o.items.reduce((s, i) => s + i.qty, 0);
      const had = (await query('SELECT 1 FROM orders WHERE UPPER(awb) = UPPER($1)', [o.awb])).rows[0];
      await query(
        `INSERT INTO orders (awb, order_id, warehouse, items, total_qty, status, synced_at, source)
         VALUES ($1,$2,$3,$4,$5,$6, now(), 'flipkart')
         ON CONFLICT (awb) DO UPDATE SET order_id=$2, warehouse=$3, items=$4, total_qty=$5, status=$6, synced_at=now(), source='flipkart'`,
        [o.awb, o.order_id, warehouse, JSON.stringify(o.items), total, o.status || null]);
      had ? updated++ : created++;
    }
    await query('INSERT INTO audit_log (user_id, action, detail) VALUES ($1,$2,$3)',
      [req.user.id, 'flipkart_import', `${orders.size} orders (${created} new, ${updated} updated), ${skipped} rows skipped, ${warehouse}`]).catch(() => {});
    return { orders: orders.size, created, updated, skipped, problems };
  });
}

// Sum of price x quantity, or null when the order has no prices (e.g. a Flipkart sheet without a price column).
function amount(items) {
  const list = items || [];
  if (!list.some(i => Number(i.price) > 0)) return null;
  return Math.round(list.reduce((s, i) => s + (Number(i.price) || 0) * (Number(i.qty) || 1), 0) * 100) / 100;
}

function shape(r) {
  const none = !(r.items || []).length;
  return { awb: r.awb, order_id: r.order_id, warehouse: r.warehouse, status: r.status, channel: r.channel || '', items: r.items, total_qty: r.total_qty, ...(none ? { items_unavailable: true } : {}) };
}
