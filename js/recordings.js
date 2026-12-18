/* Find a Video: search the server by Order ID / AWB, play from cloud or archive drive.
   Also lists videos still waiting on THIS phone (not uploaded yet). */
(() => {
  const $ = UI.$;
  const session = Auth.require();
  UI.header('recordings.html');
  const staff = ['admin', 'viewer'].includes(session.role);
  const PAGE = 30;
  let offset = 0, ticket = 0, lastQuery = '';

  document.querySelectorAll('.staff-only').forEach(el => { el.hidden = !staff; });

  // ---------- server results ----------
  const playable = r => r.status === 'in_r2' || r.status === 'archived';

  function rtoDetails(r) {
    const x = r.rto_result;
    const head = `<div class="kv"><span>RTO return</span><b>${r.rto_outcome === 'problem' ? '<span class="chip red">Problem</span>' : r.rto_outcome === 'ok' ? '<span class="chip green">All OK</span>' : '<span class="chip grey">No result yet</span>'}</b></div>`;
    if (!x) return head;
    const COND = { good: 'good', damaged: 'DAMAGED', wrong: 'WRONG ITEM' };
    const lines = x.items.map(i => `<div class="small${i.received !== i.sent || i.condition !== 'good' ? ' red' : ' muted'}">${UI.esc(i.name || i.sku)}: received ${i.received} of ${i.sent}, ${COND[i.condition] || ''}</div>`).join('');
    return head + (x.package === 'tampered' ? '<div class="small red">Package tampered or opened</div>' : '') + lines +
      (x.contents_ok === false ? '<div class="small red">Contents not complete or damaged</div>' : '') + (x.note ? `<div class="small">Note: ${UI.esc(x.note)}</div>` : '');
  }

  function card(r) {
    const el = document.createElement('div');
    el.className = 'rec ' + (playable(r) ? 'ok' : (r.status === 'recording' || r.status === 'failed') ? 'bad' : 'wait');
    el.innerHTML = `<div class="row-between"><b class="big-id">${UI.esc(r.order_id)}</b>${UI.chip(r.status)}</div>
      <div class="kv"><span>AWB</span><b class="mono">${UI.esc(r.awb)}</b></div>
      ${r.source === 'ipcam' ? `<div class="kv"><span>Recorded by</span><b>Station camera${r.station ? ' ' + UI.esc(r.station) : ''}</b></div>` : ''}
      ${r.kind === 'rto' ? rtoDetails(r) : ''}
      ${staff ? `<div class="kv"><span>${r.kind === 'rto' ? 'Unpacked by' : 'Packed by'}</span><b>${UI.esc(r.employee_name || '')}${r.station ? ' &middot; ' + UI.esc(r.station) : ''}</b></div>` : ''}
      <div class="kv"><span>Date</span><b>${UI.fmtDateTime(r.started_at)}${r.warehouse ? ' &middot; ' + UI.esc(r.warehouse) : ''}</b></div>
      <div class="kv"><span>Duration / Size</span><b>${r.duration_sec != null ? UI.fmtDuration(r.duration_sec) : '-'} &middot; ${r.file_size ? UI.fmtSize(Number(r.file_size)) : '-'}</b></div>
      ${r.version > 1 ? `<div class="small orange">${r.kind === 'rto' ? 'Recorded' : 'Packed'} again: version ${r.version}</div>` : ''}
      ${r.status === 'archived' ? '<div class="small muted">Stored on the archive drive.</div>' : ''}
      <div class="btn-row"></div>`;
    const row = $('.btn-row', el);
    if (playable(r)) {
      const b = document.createElement('button'); b.className = 'btn small-btn btn-dark'; b.textContent = 'Play';
      b.onclick = async () => { b.disabled = true; try { await play(r); } catch (e) { UI.toast(e.message, 'red', 6000); } b.disabled = false; };
      row.appendChild(b);
      if (session.role === 'admin') {
        const d = document.createElement('button'); d.className = 'btn small-btn btn-red'; d.textContent = 'Delete';
        d.onclick = async () => {
          if (!await UI.confirmBox('Delete this video?', `Order <b>${UI.esc(r.order_id)}</b>, AWB <b>${UI.esc(r.awb)}</b>. <b class="red">The video is removed and cannot be brought back.</b>`, 'Delete', 'btn-red')) return;
          d.disabled = true;
          try { await Api.del('/recordings/' + r.id); UI.toast('Video deleted', 'green'); search(); } catch (e) { UI.toast(e.message, 'red', 6000); d.disabled = false; }
        };
        row.appendChild(d);
      }
    } else if (r.status === 'expired') row.innerHTML = '<span class="small muted">Deleted (by an admin or after the 60-day period).</span>';
    else if (r.status === 'recording') row.innerHTML = '<span class="small muted">Recording in progress or not finished.</span>';
    else if (r.source === 'ipcam' && r.status === 'stopped') row.innerHTML = r.clip_error ? `<span class="small orange">Getting the clip from the camera failed: ${UI.esc(r.clip_error)}. It retries automatically.</span>` : '<span class="small muted">Getting the clip from the station camera. It is ready in a few minutes.</span>';
    else if (r.status === 'stopped' || r.status === 'uploading') row.innerHTML = '<span class="small orange">Not uploaded yet. The packer\'s phone uploads it automatically.</span>';
    else row.innerHTML = '<span class="small red">No video available.</span>';
    return el;
  }

  async function play(r) {
    const { url } = await Api.get('/recordings/' + r.id + '/play');
    const m = UI.modal({
      title: r.order_id + '  |  AWB ' + r.awb,
      html: `<video src="${UI.esc(url)}" controls playsinline autoplay style="width:100%;border-radius:10px;background:#000"></video>
             <p class="muted small">${UI.fmtDateTime(r.started_at)}${r.employee_name ? ' &middot; ' + UI.esc(r.employee_name) : ''} &middot; ${UI.fmtDuration(r.duration_sec)}</p>
             <p class="small"><a href="${UI.esc(url)}" target="_blank" rel="noopener">Open in a new tab</a> (link works for 10 minutes)</p>
             <p class="small red" id="vidErr" hidden></p>`
    });
    $('video', m.el).onerror = () => {
      const e = $('#vidErr', m.el); e.hidden = false;
      e.textContent = r.status === 'archived' ? 'Could not load the video. The archive PC may be switched off or offline.' : 'Could not load the video. Check your connection and try again.';
    };
  }

  function values() {
    const p = new URLSearchParams();
    const add = (k, v) => { v = String(v || '').trim(); if (v) p.set(k, v); };
    add('q', $('#q').value); add('status', $('#fStatus').value); add('kind', $('#fKind').value); add('source', $('#fSource').value); add('outcome', $('#fOutcome').value); add('from', $('#fFrom').value); add('to', $('#fTo').value);
    if (staff) { add('warehouse', $('#fWarehouse').value); add('employee', $('#fEmployee').value); }
    return p;
  }

  async function search(more = false) {
    const mine = ++ticket;                                    // ignore answers that arrive after a newer search
    if (!more) { offset = 0; $('#list').innerHTML = ''; $('#countLine').textContent = 'Searching...'; }
    const p = values(); lastQuery = p.toString();
    p.set('limit', PAGE); p.set('offset', offset);
    let data;
    try { data = await Api.get('/recordings?' + p.toString()); }
    catch (e) { if (mine === ticket) { $('#countLine').textContent = ''; $('#list').innerHTML = `<div class="empty red">${UI.esc(e.message)}</div>`; } return; }
    if (mine !== ticket) return;
    const list = $('#list');
    data.recordings.forEach(r => list.appendChild(card(r)));
    offset += data.recordings.length;
    $('#moreBtn').hidden = !data.has_more;
    if (!offset) list.innerHTML = '<div class="empty">No recordings found. Check the Order ID or AWB, or widen the filters.</div>';
    $('#countLine').textContent = offset ? `Showing ${offset} recording(s)${data.has_more ? '' : ' (all)'}` : '';
  }

  $('#searchForm').onsubmit = e => { e.preventDefault(); search(); };
  $('#moreBtn').onclick = () => search(true);
  $('#clearBtn').onclick = () => { ['#q', '#fStatus', '#fKind', '#fSource', '#fOutcome', '#fFrom', '#fTo', '#fWarehouse', '#fEmployee'].forEach(s => { const el = $(s); if (el) el.value = ''; }); search(); };
  ['#fStatus', '#fKind', '#fSource', '#fOutcome', '#fFrom', '#fTo', '#fWarehouse'].forEach(s => { const el = $(s); if (el) el.onchange = () => search(); });

  // ---------- videos still on this phone ----------
  function localCard(r, refresh) {
    const el = document.createElement('div'); el.className = 'rec ' + (r.storageStatus === 'recording' || r.storageStatus === 'failed' ? 'bad' : 'wait');
    el.innerHTML = `<div class="row-between"><b class="big-id">${UI.esc(r.orderId)}</b>${UI.chip(r.storageStatus)}</div>
      <div class="kv"><span>AWB</span><b class="mono">${UI.esc(r.awb)}</b></div>
      <div class="kv"><span>Date</span><b>${UI.fmtDateTime(r.startTime)}</b></div>
      <div class="kv"><span>Duration / Size</span><b>${UI.fmtDuration(r.durationSec)} &middot; ${UI.fmtSize(r.fileSize)}</b></div>
      ${r.uploadError ? `<div class="small orange">Last upload attempt: ${UI.esc(r.uploadError)}</div>` : ''}${r.recovered ? '<div class="small orange">Recovered after unexpected close</div>' : ''}${r.note ? `<div class="small orange">${UI.esc(r.note)}</div>` : ''}${r.error ? `<div class="small red">${UI.esc(r.error)}</div>` : ''}
      <div class="btn-row"></div>`;
    const row = $('.btn-row', el);
    const add = (label, cls, fn) => { const b = document.createElement('button'); b.className = 'btn small-btn ' + cls; b.textContent = label; b.onclick = async () => { b.disabled = true; try { await fn(); } catch (e) { UI.toast(e.message, 'red', 6000); } b.disabled = false; }; row.appendChild(b); };

    if (r.storageStatus === 'recording') {
      add('Recover', 'btn-orange', async () => {
        const { meta, blob } = await Storage.finalize(r, { recovered: true });
        UI.toast(blob ? 'Recovered. It will upload next.' : 'Nothing to recover', blob ? 'green' : 'red'); refresh();
      });
    } else {
      if (r.serverId && r.fileSize > 0) add('Upload now', 'btn-green', async () => { await Uploader.upload(r); UI.toast('Uploaded', 'green'); refresh(); });
      add('Play', 'btn-dark', async () => { const b = await Storage.getBlob(r); b ? UI.playVideo(r, b) : UI.toast('Video copy is not on this phone.', 'red', 5000); });
      add('Save to phone', 'btn-grey', async () => { const b = await Storage.getBlob(r); if (!b) return UI.toast('Video copy is not on this phone.', 'red'); await Storage.deliver(r, b, { interactive: true }); refresh(); });
    }
    add('Delete', 'btn-red', async () => {
      const ok = await UI.confirmBox('Delete from this phone?', `Order <b>${UI.esc(r.orderId)}</b>. <b class="red">This video has NOT reached cloud storage. Deleting it loses it for good.</b>`, 'Delete', 'btn-red');
      if (ok) { await Storage.deleteRecording(r.id); UI.toast('Deleted', 'green'); refresh(); }
    });
    return el;
  }

  async function renderLocal() {
    let all = [];
    try { await DB.open(); all = await DB.all('recordings'); } catch (e) { /* no local database (private mode) */ }
    const rows = all.filter(r => r.storageStatus !== 'saved' && r.storageStatus !== 'download_triggered' && (staff || r.employeeId === session.employeeId))
      .sort((a, b) => b.startTime.localeCompare(a.startTime));
    $('#localBox').hidden = !rows.length;
    const box = $('#localList'); box.innerHTML = '';
    rows.forEach(r => box.appendChild(localCard(r, renderLocal)));
  }

  // ---------- go ----------
  const q0 = new URLSearchParams(location.search).get('q');       // e.g. recordings.html?q=RM488174
  if (q0) $('#q').value = q0;
  const kind0 = new URLSearchParams(location.search).get('kind');
  if (kind0) { $('#fKind').value = kind0; $('#moreFilters').open = true; }
  renderLocal();
  search();
})();
