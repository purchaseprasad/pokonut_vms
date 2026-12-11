import { config } from './config.js';

export class KwikshipError extends Error {
  constructor(message, status, code) { super(message); this.status = status; this.code = code; }
}

async function call(path, params) {
  const url = new URL(config.kwikship.baseUrl.replace(/\/$/, '') + path);
  for (const [k, v] of Object.entries(params || {})) url.searchParams.set(k, v);
  let lastErr;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(url, {
        headers: { 'gk-app-id': config.kwikship.appId, 'gk-app-secret': config.kwikship.appSecret },
        signal: AbortSignal.timeout(10000)
      });
      const body = await res.json().catch(() => ({}));
      if (res.ok && body.success !== false) return body;
      const code = body.error?.code || 'HTTP_' + res.status;
      const msg = body.error?.message || 'KwikShip request failed';
      if (res.status >= 500) { lastErr = new KwikshipError(msg, res.status, code); }
      else throw new KwikshipError(msg, res.status, code);
    } catch (e) {
      if (e instanceof KwikshipError && e.status < 500) throw e;
      lastErr = e instanceof KwikshipError ? e : new KwikshipError(e.message || 'Network error', 0, 'NETWORK');
    }
    await new Promise(r => setTimeout(r, 400 * 2 ** attempt)); // exponential backoff on 5xx / network
  }
  throw lastErr;
}

export function warehouseFrom(pickup) {
  const text = [pickup?.name, pickup?.city, pickup?.address_line_1, pickup?.address_line_2, pickup?.state]
    .filter(Boolean).join(' ').toLowerCase();
  for (const [wh, words] of Object.entries(config.warehouseMatch)) {
    if (words.some(w => text.includes(w))) return wh;
  }
  return '';
}

const norm = s => String(s ?? '').trim().toUpperCase();

// New orders can exist as shipments before they show in the orders list, and the shipments
// endpoint has no SKUs. Confirm the AWB is real and take the warehouse from the pickup city,
// so packing can continue; the screen says the item list is not available.
async function shipmentFallback(code) {
  if (code.startsWith('#') || /\s/.test(code)) return null;     // shipments are looked up by AWB only
  let d;
  try { d = (await call('/api/v1/shipments/' + encodeURIComponent(code))).data; }
  catch (e) { if (e instanceof KwikshipError && e.status >= 400 && e.status < 500 && e.status !== 401 && e.status !== 403) return null; throw e; }
  if (!d?.awb) return null;
  return {
    awb: d.awb,
    order_id: d.order_id || d.awb,
    warehouse: warehouseFrom(d.pickup_address),
    status: d.status,
    items: [],
    total_qty: 0,
    items_unavailable: true
  };
}

// Finds an order by AWB or Order ID. Returns only what the packing screen needs
// (no customer name, phone or address).
export async function lookup(code) {
  const c = norm(code);
  // KwikShip stores Shopify-style IDs as "#1234" and searches from the start of the value,
  // so a bare "1234" must also be tried as "#1234".
  const raw = code.trim();
  const queries = raw.startsWith('#') ? [raw] : [raw, '#' + raw];
  const same = o => [c, '#' + c].includes(norm(o.order_id)) || norm(o.awb) === c;
  // Every KwikShip call takes a few hundred ms, so ask all the ways it could be found at the same time
  // instead of one after another. The shipment lookup is only used when the orders list has nothing.
  const [lists, ship] = await Promise.all([
    Promise.all(queries.map(q => call('/api/v1/orders', { search: q, per_page: 10 }))),
    shipmentFallback(raw).catch(() => null)
  ]);
  const hit = lists.flatMap(l => l.data || []).find(same);
  if (!hit) return ship;
  const detail = (await call('/api/v1/orders/' + encodeURIComponent(hit.order_id))).data;
  const items = (detail.items || []).map(i => ({ sku: i.sku, name: i.name, qty: Number(i.quantity) || 1, price: Number(i.price) || 0 }));
  return {
    awb: detail.awb || hit.awb || '',
    order_id: detail.order_id,
    warehouse: warehouseFrom(detail.pickup_address),
    status: detail.status,
    channel: detail.channel || hit.channel || '',
    items,
    total_qty: items.reduce((s, i) => s + i.qty, 0)
  };
}
