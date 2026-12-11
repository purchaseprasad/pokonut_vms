/* Import Flipkart orders (admin only). The file is read in this browser; only the few columns we need are sent. */
(() => {
  const $ = UI.$;
  Auth.require('admin');
  UI.header('import.html');

  // header text -> field. Headers are compared without spaces, dots or case.
  const FIELDS = {
    awb: ['trackingid', 'trackingno', 'awb', 'awbno'],
    order_id: ['orderid'],
    status: ['orderstate', 'orderstatus'],
    sku: ['sku'],
    name: ['product', 'productname'],
    qty: ['quantity', 'qty'],
    price: ['sellingprice', 'itemprice', 'unitprice', 'price', 'invoiceamount']      // optional
  };
  const norm = s => String(s).toLowerCase().replace(/[^a-z0-9]/g, '');
  let rows = [];

  function pickColumns(sample) {
    const map = {}, byNorm = {};
    Object.keys(sample).forEach(k => { byNorm[norm(k)] = k; });
    for (const [field, names] of Object.entries(FIELDS)) {
      const hit = names.find(n => byNorm[n]);
      if (hit) map[field] = byNorm[hit];
    }
    return map;
  }

  async function readFile(file) {
    const buf = await file.arrayBuffer();
    const wb = XLSX.read(buf, { type: 'array', cellDates: false });
    const ws = wb.Sheets[wb.SheetNames[0]];
    return XLSX.utils.sheet_to_json(ws, { defval: '', raw: false });
  }

  $('#file').onchange = async e => {
    const f = e.target.files[0];
    $('#result').innerHTML = ''; $('#uploadBtn').disabled = true; rows = [];
    if (!f) { $('#preview').innerHTML = ''; return; }
    try {
      const raw = await readFile(f);
      if (!raw.length) { $('#preview').innerHTML = '<span class="red">The file has no rows.</span>'; return; }
      const map = pickColumns(raw[0]);
      const missing = ['awb', 'order_id', 'qty'].filter(k => !map[k]).concat(map.sku || map.name ? [] : ['sku or product']);
      if (missing.length) {
        const label = { awb: 'Tracking ID', order_id: 'Order Id', qty: 'Quantity', 'sku or product': 'SKU or Product' };
        $('#preview').innerHTML = `<span class="red">Missing column: ${missing.map(m => label[m] || m).join(', ')}. Check you uploaded the Flipkart orders file.</span>`;
        return;
      }
      rows = raw.map(r => ({
        order_id: String(r[map.order_id] ?? ''), awb: String(r[map.awb] ?? ''), status: map.status ? String(r[map.status] ?? '') : '',
        sku: map.sku ? String(r[map.sku] ?? '') : '', name: map.name ? String(r[map.name] ?? '') : '', qty: String(r[map.qty] ?? '1'),
        price: map.price ? String(r[map.price] ?? '') : ''
      })).filter(r => r.awb || r.order_id);
      const awbs = new Set(rows.filter(r => r.awb).map(r => r.awb.trim().toUpperCase()));
      $('#preview').innerHTML = `<b>${rows.length}</b> rows found, <b>${awbs.size}</b> parcels (Tracking IDs). ${map.price ? 'Price column: <b>' + UI.esc(map.price) + '</b>.' : '<span class="muted">No price column found, so prices will show as "-" in Orders.</span>'} Ready to upload.`;
      $('#uploadBtn').disabled = !rows.length;
    } catch (err) {
      $('#preview').innerHTML = '<span class="red">Could not read this file. Use the .xlsx or .csv file from Flipkart.</span>';
    }
  };

  $('#uploadBtn').onclick = async () => {
    const btn = $('#uploadBtn'); btn.disabled = true; btn.textContent = 'Uploading...';
    $('#result').innerHTML = '';
    try {
      const r = await Api.post('/orders/import-flipkart', { warehouse: $('#wh').value, rows });
      $('#result').innerHTML = `<div class="alert-green card" style="margin:0"><b>Done.</b> ${r.orders} parcels: ${r.created} new, ${r.updated} updated${r.skipped ? `, ${r.skipped} rows skipped` : ''}.
        ${r.problems && r.problems.length ? '<div class="small muted">' + r.problems.map(UI.esc).join('<br>') + '</div>' : ''}</div>`;
      UI.toast('Orders imported', 'green');
      $('#file').value = ''; rows = []; $('#preview').innerHTML = '';
    } catch (e) {
      $('#result').innerHTML = `<div class="alert-red">${UI.esc(e.message)}${e.extra && e.extra.problems ? '<br>' + e.extra.problems.map(UI.esc).join('<br>') : ''}</div>`;
      btn.disabled = false;
    }
    btn.textContent = 'Upload orders';
  };
})();
