// Every order comes from our own OMS (Supabase Edge Function "order-lookup"): Shopify and all marketplaces, one place.
// The OMS returns: { order_id, awb, channel, warehouse, status, items: [{ sku, name, qty, mrp }] } and no customer data.
import { config, omsConfigured } from './config.js';

export class OmsError extends Error {
  constructor(message, status, code) { super(message); this.status = status; this.code = code; }
}

const debug = (...a) => { if (process.env.OMS_DEBUG === '1') console.log('[oms]', ...a); };

async function omsLookup(code) {
  const url = new URL(config.oms.url);
  url.searchParams.set('code', code);
  let last;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(url, { headers: { 'x-vms-key': config.oms.key }, signal: AbortSignal.timeout(8000) });
      if (res.status === 404) return null;
      if (res.status === 401 || res.status === 403) throw new OmsError('The order system rejected our key', res.status, 'OMS_AUTH');
      const body = await res.json().catch(() => ({}));
      if (res.status === 409) {   // NOT_ELIGIBLE (+ status) or AMBIGUOUS
        const why = body.code === 'AMBIGUOUS' ? 'More than one order matches ' + code + '. Scan the AWB instead.'
          : 'Order ' + code + ' cannot be packed' + (body.status ? ' (status: ' + body.status + ')' : '') + '.';
        throw new OmsError(why, 409, body.code || 'NOT_ELIGIBLE');
      }
      if (!res.ok) { last = new OmsError(typeof body.error === 'string' ? body.error : (body.code || 'Order system error'), res.status, 'OMS_ERROR'); if (res.status < 500) throw last; }
      else return fromOms(body);
    } catch (e) {
      if (e instanceof OmsError && e.status < 500) throw e;
      last = e instanceof OmsError ? e : new OmsError(e.message || 'Network error', 0, 'NETWORK');
    }
    await new Promise(r => setTimeout(r, 300));
  }
  throw last;
}

export function fromOms(b) {
  const items = (Array.isArray(b.items) ? b.items : []).map(i => {
    const mrp = Number(i.mrp ?? i.price) || 0;
    return { sku: String(i.sku ?? '-'), name: String(i.name ?? i.sku ?? ''), qty: Math.max(1, Math.round(Number(i.qty ?? i.quantity)) || 1), mrp, price: mrp };
  });
  debug(`found ${b.order_id}: ${items.length} item(s), channel ${b.channel}, warehouse ${b.warehouse}`);
  return {
    awb: String(b.awb ?? ''),
    order_id: String(b.order_id ?? ''),
    warehouse: String(b.warehouse ?? '').trim().toUpperCase(),
    status: String(b.status ?? ''),
    channel: String(b.channel ?? ''),
    items,
    total_qty: items.reduce((s, i) => s + i.qty, 0),
    source: 'oms',
    ...(items.length ? {} : { items_unavailable: true })
  };
}

// Find an order by AWB or order id. null = the OMS does not know it. Throws OmsError when the OMS cannot be reached or refuses us.
export async function lookup(code) {
  if (!omsConfigured()) throw new OmsError('The order system is not set up', 503, 'NOT_CONFIGURED');
  return omsLookup(code);
}
