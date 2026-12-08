/* Order master: upload (CSV / Excel), lookup by AWB or Order ID, OMS-ready provider.
   Your shipment report columns are recognised automatically:
   AWB, Order Code, Items, SKU Code, Total Quantity Of Items, Shipper Name, City, ... */
const Orders = (() => {
  const norm = v => String(v == null ? '' : v).trim().toUpperCase();
  const key = h => String(h).toLowerCase().replace(/[^a-z0-9]/g, '');
  const clean = a => a.map(s => s.trim()).filter(Boolean);
  const str = v => String(v == null ? '' : v);
  const splitSkus = v => clean(str(v).split(/[;|\n,]/));
  // Product names may contain commas ("Oil, 500ml"), so split on ; | newline first and
  // only try commas when that gives exactly one name per SKU.
  const splitNames = (v, skuCount) => {
    const a = clean(str(v).split(/[;|\n]/));
    if (a.length === skuCount || skuCount < 2) return a;
    const b = clean(str(v).split(','));
    return b.length === skuCount ? b : a;
  };

  // ---------- parsing ----------
  // Delimiter is auto-detected from the header line: tab (copied from Excel), comma or semicolon.
  function detectDelimiter(text) {
    const first = text.split(/\r?\n/, 1)[0] || '';
    const n = ch => first.split(ch).length - 1;
    const best = [['\t', n('\t')], [',', n(',')], [';', n(';')]].sort((a, b) => b[1] - a[1])[0];
    return best[1] ? best[0] : ',';
  }

  function parseCSV(text, delim) {
    text = text.replace(/^﻿/, '');
    delim = delim || detectDelimiter(text);
    const rows = []; let row = [], cur = '', q = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (q) {
        if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; }
        else cur += c;
      } else if (c === '"') q = true;
      else if (c === delim) { row.push(cur); cur = ''; }
      else if (c === '\n' || c === '\r') {
        if (c === '\r' && text[i + 1] === '\n') i++;
        row.push(cur); cur = ''; rows.push(row); row = [];
      } else cur += c;
    }
    if (cur !== '' || row.length) { row.push(cur); rows.push(row); }
    return rows.filter(r => r.some(c => String(c).trim() !== ''));
  }

  function rowsToObjects(rows) {
    if (!rows.length) return [];
    const head = rows[0].map(key);
    return rows.slice(1).map(r => { const o = {}; head.forEach((h, i) => { if (h) o[h] = r[i] == null ? '' : r[i]; }); return o; });
  }

  function loadScript(src) {
    return new Promise((res, rej) => {
      const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => rej(new Error('Could not load ' + src)); document.head.appendChild(s);
    });
  }

  async function readFile(file) {
    const name = file.name.toLowerCase();
    if (/\.(xlsx|xls|xlsm)$/.test(name)) {
      if (!window.XLSX) await loadScript('js/lib/xlsx.full.min.js');
      const wb = XLSX.read(await file.arrayBuffer(), { type: 'array' });
      const ws = wb.Sheets[wb.SheetNames[0]];
      const aoa = XLSX.utils.sheet_to_json(ws, { header: 1, raw: false, defval: '' });
      return rowsToObjects(aoa);
    }
    return rowsToObjects(parseCSV(await file.text()));
  }

  // Which warehouse ships this order? Invoice like "HCCPL/PNJ/26-27/0001692" (BLR / PNJ),
  // else the pickup address. Returns '' when unknown (order is then allowed anywhere).
  function warehouseOf(o) {
    const code = (String(o.invoiceno || '').toUpperCase().match(/\/([A-Z]{3})\//) || [])[1];
    const m = VMS_CONFIG.invoiceWarehouse || {};
    if (code && m[code]) return m[code];
    const addr = String(o.pickupaddress || '').toLowerCase();
    if (addr.includes('pinjore')) return 'PINJORE';
    if (addr.includes('bengaluru') || addr.includes('bangalore')) return 'BANGALORE';
    return '';
  }

  // ---------- import ----------
  // One shipment may span several rows (one per SKU) or hold several SKUs in one cell.
  function buildOrders(objs) {
    const map = new Map();
    let skipped = 0;
    for (const o of objs) {
      const awb = norm(o.awb || o.trackingid || o.awbnumber || o.trackingnumber);
      const orderCode = norm(o.ordercode || o.orderid || o.order || o.merchantorderid);
      const k = awb || orderCode;
      if (!k) { skipped++; continue; }
      const skus = splitSkus(o.skucode || o.sku || o.skus);
      const names = splitNames(o.items || o.productname || o.itemname || o.product, skus.length);
      const totalQty = parseInt(o.totalquantityofitems || o.quantity || o.qty || o.totalquantity, 10) || 0;

      let ord = map.get(k);
      if (!ord) {
        ord = {
          awb: k, orderCode: orderCode || k, lines: [], totalQty: 0, warehouse: warehouseOf(o), invoiceNo: o.invoiceno || '',
          shipper: o.shippername || '', status: o.status || '', paymentMode: o.paymentmode || '',
          city: o.city || '', state: o.state || '', pincode: o.pincode || '', createdAt: o.ordercreatedat || ''
        };
        map.set(k, ord);
      }
      const n = Math.max(skus.length, names.length, 1);
      for (let i = 0; i < n; i++) {
        const sku = skus[i] || (skus.length === 1 ? skus[0] : '') || '-';
        const name = names.length === n ? names[i] : (names.length ? names.join(', ') : '-');
        const qty = n === 1 ? (totalQty || 1) : 0;   // per-line qty unknown when several SKUs share one total
        const dupe = ord.lines.find(l => l.sku === sku && l.name === name);
        if (dupe) dupe.qty += qty; else ord.lines.push({ sku, name, qty });
      }
      ord.totalQty += totalQty;
    }
    const list = [...map.values()].map(o => { if (!o.totalQty) o.totalQty = o.lines.reduce((s, l) => s + l.qty, 0); return o; });
    return { list, skipped };
  }

  async function importFile(file) {
    const objs = await readFile(file);
    if (!objs.length) throw new Error('The file has no data rows.');
    const first = objs[0];
    if (!('awb' in first) && !('ordercode' in first) && !('orderid' in first))
      throw new Error('Could not find an "AWB" or "Order Code" column in the first row of the file.');
    const { list, skipped } = buildOrders(objs);
    await DB.bulkPut('orders', list);
    return { imported: list.length, skipped, rows: objs.length };
  }

  // ---------- lookup (swap this for OMS later) ----------
  async function fromLocal(code) {
    const c = norm(code);
    let o = await DB.get('orders', c);
    if (!o) { const m = await DB.byIndex('orders', 'orderCode', c); o = m[0]; }
    return o || null;
  }

  async function fromOMS(code) {
    const cfg = VMS_CONFIG.oms;
    if (!cfg.enabled || !cfg.baseUrl) return null;
    const res = await fetch(cfg.baseUrl + cfg.path.replace('{code}', encodeURIComponent(code)),
      { headers: cfg.token ? { Authorization: 'Bearer ' + cfg.token } : {} });
    if (!res.ok) return null;
    const j = await res.json();
    const lines = (j.lines || []).map(l => ({ sku: l.sku, name: l.name || '-', qty: Number(l.qty) || 1 }));
    return { awb: norm(j.awb || code), orderCode: norm(j.orderId || code), lines, totalQty: lines.reduce((s, l) => s + l.qty, 0), source: 'OMS' };
  }

  async function find(code) {
    return (await fromLocal(code)) || (await fromOMS(code));
  }

  const SAMPLE = [
    { awb: '12345678901234', ordercode: 'ORD102456', items: 'Pokonut Coconut Chips 100g', skucode: 'PKN-CC-100', totalquantityofitems: '2', shippername: 'Delhivery', city: 'Bengaluru', status: 'Ready To Ship' },
    { awb: '12345678901235', ordercode: 'ORD102457', items: 'Pokonut Tender Coconut Powder 200g; Pokonut Coconut Oil 500ml', skucode: 'PKN-TCP-200; PKN-OIL-500', totalquantityofitems: '3', shippername: 'Bluedart', city: 'Mysuru', status: 'Ready To Ship' },
    { awb: '12345678901236', ordercode: 'ORD102458', items: 'Pokonut Gift Box', skucode: 'PKN-GB-01', totalquantityofitems: '1', shippername: 'Ecom Express', city: 'Chennai', status: 'Ready To Ship' }
  ];
  async function loadSample() { const { list } = buildOrders(SAMPLE); await DB.bulkPut('orders', list); return list.length; }

  return { importFile, find, loadSample, count: () => DB.count('orders'), clear: () => DB.clear('orders'), parseCSV, buildOrders, rowsToObjects, norm };
})();
if (typeof module !== 'undefined') module.exports = Orders;
