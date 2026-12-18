/* IP camera packing: the station's camera (through the NVR) records the video. This screen only scans the AWB to
   start and stop, and tells the server the times. The archive PC fetches the clip from the NVR afterwards.
   Nothing is recorded or saved on this phone/PC. */
(() => {
  const $ = UI.$;
  const session = Auth.require();
  UI.header('ipcam.html');

  let state = 'idle';             // idle | starting | recording | saving
  let cam, scanner, order, recId = null, startedLocal = 0, timerInt, lastStartAt = 0;

  window.__vmsBusy = () => state === 'recording' || state === 'saving' || state === 'starting';
  window.addEventListener('beforeunload', e => { if (window.__vmsBusy()) { e.preventDefault(); e.returnValue = ''; return ''; } });

  $('#stationLine').innerHTML = session.station
    ? `Camera of station <b>${UI.esc(session.station)}</b> (the station you chose at login).`
    : '<b class="red">No station chosen. Log out and choose your packing station, it tells which camera to use.</b>';

  function beep(ok) {
    try {
      const a = new (window.AudioContext || window.webkitAudioContext)(), o = a.createOscillator(), g = a.createGain();
      o.frequency.value = ok ? 1100 : 300; g.gain.value = 0.08; o.connect(g); g.connect(a.destination); o.start(); o.stop(a.currentTime + (ok ? 0.12 : 0.4));
    } catch (e) { }
    if (navigator.vibrate) { try { navigator.vibrate(ok ? 60 : [200, 80, 200]); } catch (e) { } }
  }
  function setState(text, cls) { const b = $('#stateBar'); b.textContent = text; b.className = 'statebar ' + cls; }
  const tick = () => {
    const secs = (Date.now() - startedLocal) / 1000;
    $('#timer').textContent = UI.fmtDuration(secs);
    if (state === 'recording' && secs > VMS_CONFIG.maxRecordingMin * 60) { UI.toast('Recording auto-finished (time limit)', 'orange', 6000); finish(); }
  };

  // ---------- scanning camera ----------
  async function startCamera() {
    $('#camMsg').hidden = true; if (state === 'idle') setState('Starting camera...', 'idle');
    try {
      cam = cam || new Camera($('#preview'));
      await cam.start();
      cam.onEnded = () => { if (state !== 'recording') startCamera(); };     // the scan camera is not the recorder: a recording goes on
      if (cam.torchSupported()) $('#torchBtn').hidden = false;
      scanner = scanner || new Scanner($('#preview'), onCode);
      scanner.onIgnored = () => { $('#lastScan').textContent = 'Not an AWB: aim at the long barcode'; };
      await scanner.init(); scanner.start();
      if (state === 'idle') setState(session.station ? 'Ready: scan the AWB to start' : 'Choose a packing station first', session.station ? 'idle' : 'red');
    } catch (e) {
      const m = $('#camMsg'); m.hidden = false;
      m.innerHTML = UI.esc(Camera.explain(e)) + '<br>You can still type the AWB below.<br><button class="btn btn-dark" id="retryCam">Try camera again</button>';
      $('#retryCam').onclick = startCamera;
      if (state === 'idle') setState('Scanning camera not available', 'red');      // a running recording keeps its banner
    }
  }
  let torchOn = false;
  $('#torchBtn').onclick = async () => { try { torchOn = !torchOn; await cam.setTorch(torchOn); } catch (e) { UI.toast('Torch not available', 'red'); } };

  const squash = s => String(s).toUpperCase().replace(/[^A-Z0-9]/g, '');
  const isComplete = c => { const n = squash(c); return n === squash(VMS_CONFIG.completeBarcode) || (VMS_CONFIG.completeAliases || []).some(a => n.includes(a)); };
  const sameOrder = c => { const n = squash(c); return !!order && (n === squash(order.awb) || n === squash(order.orderCode)); };

  function onCode(raw) {
    const code = raw.trim(); if (!code) return;
    $('#lastScan').textContent = 'Read: ' + code;
    if (isComplete(code)) { if (state === 'recording') { beep(true); finish(); } else UI.toast('Complete code read, but nothing is being recorded', 'orange'); return; }
    if (state === 'recording') {
      if (sameOrder(code)) { if ((Date.now() - lastStartAt) / 1000 < VMS_CONFIG.minToggleSec) return; beep(true); finish(); }
      else UI.toast('Finish the current order first (scan its AWB again)', 'orange');
      return;
    }
    if (state === 'idle') begin(code);
  }
  $('#manualForm').onsubmit = e => { e.preventDefault(); const v = $('#manualCode').value.trim(); $('#manualCode').value = ''; if (v) onCode(v); };

  // ---------- order on screen ----------
  function showOrder(o) {
    $('#orderCard').hidden = false;
    $('#fOrder').value = o.orderCode; $('#fAwb').value = o.awb; $('#fQty').value = o.totalQty || '-'; $('#fStation').value = session.station || '-';
    $('#skuBody').innerHTML = o.itemsUnavailable
      ? '<tr><td colspan="3"><b>Item list not available yet.</b> Check the parcel against the invoice.</td></tr>'
      : o.lines.map(l => `<tr><td><b>${UI.esc(l.sku)}</b></td><td>${UI.esc(l.name)}</td><td>${l.qty || ''}</td></tr>`).join('');
  }
  const toOrder = o => ({ orderCode: o.order_id, awb: o.awb, totalQty: o.total_qty,
    lines: (o.items || []).map(i => ({ sku: i.sku, name: i.name, qty: i.qty })), itemsUnavailable: !!o.items_unavailable || !(o.items || []).length });

  function showRecording(startedMs) {
    state = 'recording'; startedLocal = startedMs; lastStartAt = Date.now();
    $('#recBadge').hidden = false; $('#scanBadge').hidden = true; $('#camwrap').classList.add('recording'); $('#doneTop').hidden = false;
    clearInterval(timerInt); tick(); timerInt = setInterval(tick, 500);
    showOrder(order);
    setState(`RECORDING ${order.orderCode} on camera ${session.station} - scan the same AWB again to finish`, 'red');
  }

  async function begin(code) {
    if (!session.station) { UI.toast('Log out and choose your packing station first', 'red', 6000); return; }
    state = 'starting'; $('#resultCard').hidden = true;
    setState('Checking ' + code + '...', 'orange');
    try {
      const r = await Api.get('/orders/lookup/' + encodeURIComponent(code));
      order = toOrder(r.order);
      const body = { awb: order.awb, station: session.station, source: 'ipcam' };
      for (let again = true; again;) {
        again = false;
        try { recId = (await Api.post('/recordings/start', body)).recording.id; }
        catch (e) {
          if (e.code !== 'ALREADY_PACKED') throw e;
          beep(false); setState('Already recorded: waiting for your answer', 'orange');
          const ok = await UI.confirmBox('Already recorded', `Order <b>${UI.esc(order.orderCode)}</b> already has ${e.extra.previous} packing video(s). Record again (re-pack)? The old video is kept.`, 'Record again');
          if (!ok) { state = 'idle'; order = null; setState('Ready: scan the AWB to start', 'idle'); return; }
          body.confirm_repack = true; again = true;
        }
      }
      beep(true); showRecording(Date.now());
    } catch (e) {
      order = null; recId = null; beep(false); state = 'idle';
      setState(e.message, 'red'); UI.toast(e.message, 'red', 6000);
      if (e.code === 'WRONG_WAREHOUSE') UI.modal({ title: 'Wrong warehouse', html: '<p>' + UI.esc(e.message) + '</p><p class="small muted">Do not pack it here.</p>' });
    }
  }

  async function finish() {
    if (state !== 'recording') return;
    state = 'saving'; $('#doneBtn').disabled = true; $('#doneTop').disabled = true;
    setState('Saving...', 'orange');
    try {
      await Api.post('/recordings/' + recId + '/stop', {});       // the server's own clock marks the end, like the start
    } catch (e) {
      if (e.code !== 'NOT_RECORDING') {
        state = 'recording'; $('#doneBtn').disabled = false; $('#doneTop').disabled = false;
        setState('Could not finish: ' + e.message + ' Scan again to retry.', 'red'); UI.toast(e.message, 'red', 6000); return;
      }
    }
    clearInterval(timerInt);
    const done = order;
    $('#recBadge').hidden = true; $('#doneTop').hidden = true; $('#scanBadge').hidden = false; $('#camwrap').classList.remove('recording');
    $('#orderCard').hidden = true; $('#doneBtn').disabled = false; $('#doneTop').disabled = false;
    const c = $('#resultCard'); c.hidden = false; c.className = 'card alert-green';
    c.innerHTML = `<h2>${UI.esc(done.orderCode)}</h2><p>Finished. The video from camera ${UI.esc(session.station)} is fetched in a few minutes. You can scan the next order.</p>`;
    order = null; recId = null; state = 'idle';
    setState('Done. Scan the next AWB or Order ID', 'idle');
    loadRecent();
  }
  $('#doneBtn').onclick = () => finish();
  $('#doneTop').onclick = () => finish();

  // ---------- recent list ----------
  const STATUS = { recording: ['Recording', 'red'], stopped: ['Getting clip', 'orange'], archived: ['Clip saved', 'green'], failed: ['Cancelled', 'red'], expired: ['Deleted', 'grey'] };
  async function loadRecent() {
    try {
      const { recordings } = await Api.get('/recordings?source=ipcam&limit=8');
      $('#recent').innerHTML = recordings.length ? recordings.map(r => {
        const [t, c] = STATUS[r.status] || [r.status, 'grey'];
        return `<div class="rec ${c === 'green' ? 'ok' : c === 'red' ? 'bad' : 'wait'}"><div class="row-between"><b>${UI.esc(r.order_id)}</b><span class="chip ${c}">${t}</span></div>
          <div class="kv"><span>${UI.esc(r.station || '')}</span><b>${UI.fmtDateTime(r.started_at)}</b></div>${r.clip_error ? `<div class="small orange">${UI.esc(r.clip_error)}</div>` : ''}</div>`;
      }).join('') : '<div class="empty">No camera recordings yet.</div>';
    } catch (e) { /* the list is only a convenience */ }
  }
  setInterval(loadRecent, 20000);

  // ---------- go: pick up a recording still open after a reload ----------
  (async () => {
    try {
      const { recordings } = await Api.get('/recordings/active');
      const open = recordings.find(r => r.source === 'ipcam');
      if (open) {
        const r = await Api.get('/orders/lookup/' + encodeURIComponent(open.awb)).catch(() => null);
        order = r ? toOrder(r.order) : { orderCode: open.order_id, awb: open.awb, totalQty: 0, lines: [], itemsUnavailable: true };
        recId = open.id;
        showRecording(new Date(open.started_at).getTime());
        UI.toast('Continuing the recording of ' + order.orderCode, 'orange', 5000);
      }
    } catch (e) { /* not logged in or offline: the page shows it */ }
    loadRecent();
    startCamera();
  })();
})();
