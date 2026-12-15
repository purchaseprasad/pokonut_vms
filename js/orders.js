/* Orders tab: search an order and see its items, price and quantity. */
(() => {
  const $ = UI.$;
  Auth.require();
  UI.header('orders.html');

  const money = n => (n || n === 0) && n > 0 ? '₹' + Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 }) : '-';

  function card(o) {
    const hasMrp = (o.items || []).some(i => i.mrp != null);                 // orders from our OMS carry MRP
    const unit = i => hasMrp ? i.mrp : i.price;
    const rows = (o.items || []).map(i => `<tr>
      <td>${UI.esc(i.name)}<div class="muted small mono">${UI.esc(i.sku)}</div></td>
      <td class="num">${i.qty || ''}</td><td class="num">${money(unit(i))}</td><td class="num">${money((unit(i) || 0) * (i.qty || 1))}</td></tr>`).join('');
    const body = o.items_unavailable
      ? '<p class="muted">Item list is not available yet (the OMS has no items for this order yet).</p>'
      : `<div class="tablescroll"><table class="skutable"><thead><tr><th>Product</th><th class="num">Qty</th><th class="num">${hasMrp ? 'MRP' : 'Price'}</th><th class="num">Amount</th></tr></thead><tbody>${rows}</tbody>
         <tfoot><tr><td><b>Total</b></td><td class="num"><b>${o.total_qty || 0}</b></td><td></td><td class="num"><b>${money(o.total_amount)}</b></td></tr></tfoot></table></div>`;
    return `<div class="card">
      <div class="row-between"><div><b>${UI.esc(o.order_id)}</b><div class="muted small">AWB ${UI.esc(o.awb)} &middot; ${UI.esc(o.warehouse || '')}</div></div>
      ${o.status ? `<span class="chip grey">${UI.esc(o.status)}</span>` : ''}</div>
      ${o.channel ? `<div class="small" style="margin-top:6px">Channel: <b>${UI.esc(o.channel)}</b></div>` : ''}${body}</div>`;
  }

  async function search(q) {
    const list = $('#list'), line = $('#countLine');
    list.innerHTML = ''; line.textContent = 'Searching...';
    try {
      const r = await Api.get('/orders/search?q=' + encodeURIComponent(q));
      line.textContent = r.orders.length ? `${r.orders.length} order(s)${r.orders.length >= 30 ? ' (showing the first 30, refine your search)' : ''}` : '';
      list.innerHTML = r.orders.length ? r.orders.map(card).join('') : '<div class="empty">No order found. Check the Order ID or AWB.</div>';
    } catch (e) { line.innerHTML = `<span class="red">${UI.esc(e.message)}</span>`; }
  }

  // Camera barcode scan: fills the search box with the AWB and searches straight away.
  let cam = null, scanner = null;
  function stopScan() {
    if (scanner) scanner.stop();
    if (cam) cam.stop();
    cam = scanner = null;
    $('#scanWrap').hidden = true; $('#scanBtn').textContent = 'Scan AWB with camera';
  }
  $('#scanBtn').onclick = async () => {
    if (cam) return stopScan();
    $('#scanErr').hidden = true; $('#scanWrap').hidden = false; $('#scanBtn').textContent = 'Stop camera';
    try {
      cam = new Camera($('#scanVideo'));
      await cam.start();
      scanner = new Scanner($('#scanVideo'), code => {
        if (navigator.vibrate) navigator.vibrate(60);
        $('#q').value = code; stopScan(); search(code);
      });
      await scanner.init(); scanner.start();
    } catch (e) {
      stopScan();
      $('#scanErr').hidden = false; $('#scanErr').textContent = Camera.explain(e);
    }
  };
  document.addEventListener('visibilitychange', () => { if (document.hidden && cam) stopScan(); });

  $('#searchForm').onsubmit = e => { e.preventDefault(); const q = $('#q').value.trim(); if (q) search(q); };
  const pre = new URLSearchParams(location.search).get('q');
  if (pre) { $('#q').value = pre; search(pre); }
})();
