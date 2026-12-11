/* Dashboard (admin and viewer): numbers come from the server, not this phone. */
(() => {
  const $ = UI.$;
  const session = Auth.require('staff');
  UI.header('dashboard.html');
  $('#exportBtn').hidden = session.role !== 'admin';

  const GB = 1024 ** 3;
  const dur = s => s ? UI.fmtDuration(s) : '-';

  function bars(el, entries, cls) {
    const max = Math.max(1, ...entries.map(e => e.value));
    el.innerHTML = entries.length
      ? entries.map(e => `<div class="bar"><span class="bl">${UI.esc(e.label)}</span><div class="bt"><i class="${e.cls || cls}" style="width:${Math.max(3, e.value / max * 100)}%"></i></div><b>${e.value}</b></div>`).join('')
      : '<div class="empty">No data yet.</div>';
  }

  function draw(s, st) {
    $('#loadMsg').hidden = true;
    $('#kToday').textContent = s.today;
    $('#kTotal').textContent = s.total;
    $('#kTotalLabel').textContent = `Last ${s.days} days`;
    $('#kAvg').textContent = dur(s.avg_duration_sec);
    $('#kWait').textContent = s.waiting_upload;

    // needs attention
    const label = { recording: 'Still recording', stopped: 'Not uploaded', uploading: 'Upload stuck', failed: 'Failed' };
    $('#attnCard').hidden = !s.attention.length;
    $('#attn').innerHTML = s.attention.map(a => `<div class="row-between recrow">
      <div><b>${UI.esc(a.order_id)}</b> <span class="muted small">AWB ${UI.esc(a.awb)} &middot; ${UI.esc(a.employee_name || '')} &middot; ${UI.fmtDateTime(a.started_at)}</span></div>
      <span class="btn-row"><span class="chip ${a.status === 'failed' || a.status === 'recording' ? 'red' : 'orange'}">${label[a.status] || UI.esc(a.status)}</span>
      ${session.role === 'admin' ? `<button class="btn btn-grey clearBtn" data-id="${a.id}" data-awb="${UI.esc(a.awb)}" data-status="${UI.esc(a.status)}">Clear</button>` : ''}</span></div>`).join('');

    // employees: count, with average pack time in the label
    bars($('#byEmp'), s.by_employee.map(e => ({ label: `${e.name} (avg ${dur(e.avg_duration_sec)})`, value: e.count })), 'g');
    bars($('#byDate'), s.by_day.map(d => ({ label: d.day, value: d.count })), 'b');
    bars($('#byWh'), s.by_warehouse.map(w => ({ label: w.warehouse, value: w.count })), 'b');

    // storage: how close the cloud bucket is to the free 10 GB
    const pct = Math.min(100, st.r2_percent_of_free_limit);
    const cls = pct >= 85 ? 'r' : pct >= 60 ? 'o' : 'g';
    $('#storBar').innerHTML = `<div class="bar"><span class="bl">Cloud (R2)</span><div class="bt"><i class="${cls}" style="width:${Math.max(2, pct)}%"></i></div><b>${pct}%</b></div>`;
    const by = st.by_status, n = k => (by[k] ? by[k].count : 0);
    $('#storInfo').innerHTML =
      `In cloud now: <b>${n('in_r2')}</b> videos, <b>${(st.r2_bytes_in_use / GB).toFixed(2)} GB</b> of the 10 GB free limit.<br>` +
      `On the archive drive: <b>${n('archived')}</b> &middot; Deleted after retention: <b>${n('expired')}</b>` +
      (pct >= 85 ? '<br><b class="red">Cloud storage is almost full. Check that the archive PC is on and the archive job is running.</b>' : '');
  }

  async function load() {
    $('#loadMsg').hidden = false; $('#loadMsg').textContent = 'Loading...';
    try {
      const [s, st] = await Promise.all([Api.get('/recordings/summary?days=' + $('#days').value), Api.get('/recordings/stats')]);
      draw(s, st);
    } catch (e) { $('#loadMsg').hidden = false; $('#loadMsg').innerHTML = `<span class="red">${UI.esc(e.message)}</span>`; }
  }
  $('#days').onchange = load;

  // Admin: clear a stuck / failed entry (marks it failed and hides it from this list).
  $('#attn').onclick = async e => {
    const b = e.target.closest('.clearBtn'); if (!b) return;
    const warn = b.dataset.status === 'failed' ? '' : ' It will be marked as failed; if the packer\'s phone still has the video it can still be recovered there.';
    if (!await UI.confirmBox('Clear this entry?', `AWB <b>${UI.esc(b.dataset.awb)}</b> will be removed from "Needs attention".${warn}`, 'Clear')) return;
    b.disabled = true;
    try { await Api.post('/recordings/' + b.dataset.id + '/resolve', {}); UI.toast('Cleared', 'green'); load(); }
    catch (err) { b.disabled = false; UI.toast(err.message, 'red', 5000); }
  };

  $('#exportBtn').onclick = async () => {
    const b = $('#exportBtn'); b.disabled = true;
    try {
      const base = (VMS_CONFIG.api && VMS_CONFIG.api.baseUrl) || '';
      const res = await fetch(base + '/api/recordings/export.csv', { headers: { Authorization: 'Bearer ' + session.token } });
      if (!res.ok) throw new Error('Export failed (' + res.status + ')');
      const blob = await res.blob();
      const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'POKONUT_VMS_recordings_' + UI.dayKey(new Date().toISOString()) + '.csv';
      document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 30000);
    } catch (e) { UI.toast(e.message, 'red', 5000); }
    b.disabled = false;
  };

  load();
})();
