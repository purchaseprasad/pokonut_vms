// POKONUT OMS -> VMS order lookup (Supabase Edge Function).
//
// The VMS calls:   GET /functions/v1/order-lookup?code=<AWB or Order ID>     with header  x-vms-key: <shared secret>
// It gets back:    { order_id, awb, channel, warehouse, status, items: [{ sku, name, qty, price }] }
// It NEVER returns customer details: only the columns listed in MAP below are ever read from the database.
//
// >>> Fill in MAP with your real table and column names (the only part you need to edit). <<<

const MAP = {
  // The table that has one row per order (or per shipment, if the AWB lives there)
  orders: {
    table: "orders",
    pk: "id",                 // the row's primary key, used to find its items
    order_id: "order_number", // the order number the team uses, e.g. #2026810830
    awb: "awb",               // tracking number printed on the label
    channel: "channel",       // Shopify / Flipkart / Amazon / Meesho / Myntra ...
    warehouse: "warehouse",   // BANGALORE or PINJORE (see WAREHOUSE_ALIASES if yours are spelled differently)
    status: "status",
  },
  // The table that has one row per product line in an order
  items: {
    table: "order_items",
    order_fk: "order_id",     // column pointing back to orders.<pk>
    sku: "sku",
    name: "product_name",
    qty: "quantity",
    price: "price",           // per-unit selling price
  },
};

// If your warehouse values are spelled differently, map them here (compared in lower case).
const WAREHOUSE_ALIASES: Record<string, string> = {
  bangalore: "BANGALORE", bengaluru: "BANGALORE", blr: "BANGALORE",
  pinjore: "PINJORE", pnj: "PINJORE",
};

// ---------------------------------------------------------------------------------------------------------------------
import { createClient } from "npm:@supabase/supabase-js@2";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const KEY = Deno.env.get("VMS_KEY") ?? "";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

// constant-time comparison so the key cannot be guessed by timing
function sameKey(a: string, b: string) {
  const x = new TextEncoder().encode(a), y = new TextEncoder().encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

Deno.serve(async (req) => {
  if (req.method !== "GET") return json({ error: "METHOD_NOT_ALLOWED" }, 405);
  if (!KEY || !sameKey(req.headers.get("x-vms-key") ?? "", KEY)) return json({ error: "UNAUTHORIZED" }, 401);

  const code = (new URL(req.url).searchParams.get("code") ?? "").trim();
  // only plain order / tracking characters, so nothing odd reaches the database filter
  if (!code || code.length > 80 || !/^[A-Za-z0-9#_\-./]+$/.test(code)) return json({ error: "BAD_CODE" }, 400);

  const o = MAP.orders;
  const cols = [o.pk, o.order_id, o.awb, o.channel, o.warehouse, o.status].join(",");
  const bare = code.replace(/^#/, "");

  // Try the AWB first, then the order number with and without the leading "#".
  let row: Record<string, unknown> | null = null;
  for (const [col, val] of [[o.awb, code], [o.order_id, code], [o.order_id, "#" + bare], [o.order_id, bare]] as const) {
    const { data, error } = await db.from(o.table).select(cols).eq(col, val).limit(1);
    if (error) return json({ error: "DB_ERROR", message: error.message }, 500);
    if (data && data.length) { row = data[0] as Record<string, unknown>; break; }
  }
  if (!row) return json({ error: "NOT_FOUND" }, 404);

  const it = MAP.items;
  const { data: lines, error: e2 } = await db.from(it.table)
    .select([it.sku, it.name, it.qty, it.price].join(",")).eq(it.order_fk, row[o.pk] as string);
  if (e2) return json({ error: "DB_ERROR", message: e2.message }, 500);

  const wh = String(row[o.warehouse] ?? "").trim();
  return json({
    order_id: String(row[o.order_id] ?? ""),
    awb: String(row[o.awb] ?? ""),
    channel: String(row[o.channel] ?? ""),
    warehouse: WAREHOUSE_ALIASES[wh.toLowerCase()] ?? wh.toUpperCase(),
    status: String(row[o.status] ?? ""),
    items: (lines ?? []).map((l: Record<string, unknown>) => ({
      sku: String(l[it.sku] ?? ""),
      name: String(l[it.name] ?? ""),
      qty: Number(l[it.qty]) || 1,
      price: Number(l[it.price]) || 0,
    })),
  });
});
