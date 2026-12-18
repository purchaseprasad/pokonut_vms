/* Packing screen: scan -> validate -> auto record -> complete -> save. */
(() => {
  const $ = UI.$;
  const session = Auth.require();
  const RTO = document.body.dataset.mode === 'rto';      // rto.html: unpacking a returned parcel
  UI.header(RTO ? 'rto.html' : 'packing.html');

  let state = 'idle';            // idle | starting | recording | saving | review (RTO result not saved yet)
  let pending = null;            // RTO recording waiting for its result
  let cam, scanner, rec, meta, order, timerInt, lastStartAt = 0, recStartIso = null, shownResultId = null;

  window.__vmsBusy = () => state === 'recording' || state === 'saving' || state === 'starting';
  window.addEventListener('beforeunload', e => { if (window.__vmsBusy()) { e.preventDefault(); e.returnValue = ''; return ''; } });

  // ---------- helpers ----------
  function beep(ok) {
    try {
      const a = new (window.AudioContext || window.webkitAudioContext)(), o = a.createOscillator(), g = a.createGain();
      o.frequency.value = ok ? 1100 : 300; g.gain.value = 0.08; o.connect(g); g.connect(a.destination); o.start(); o.stop(a.currentTime + (ok ? 0.12 : 0.4));
    } catch (e) { }
    if (navigator.vibrate) navigator.vibrate(ok ? 60 : [200, 80, 200]);
  }
  function setState(text, cls) { const b = $('#stateBar'); b.textContent = text; b.className = 'statebar ' + cls; }
  const tick = () => {
    const secs = (Date.now() - new Date(meta ? meta.startTime : recStartIso).getTime()) / 1000;
    $('#timer').textContent = UI.fmtDuration(secs);
    if (state === 'recording' && meta && secs > VMS_CONFIG.maxRecordingMin * 60) { meta.note = 'Auto-finished after ' + VMS_CONFIG.maxRecordingMin + ' minutes'; UI.toast('Recording auto-finished (time limit)', 'orange', 6000); finish(); }
  };
  const newId = () => 'R' + Date.now().toString(36).toUpperCase() + Math.random().toString(36).slice(2, 6).toUpperCase();

  // ---------- camera ----------
  async function startCamera() {
    $('#camMsg').hidden = true;
    setState('Starting camera...', 'idle');
    try {
      cam = cam || new Camera($('#preview'));
      await cam.start();
      cam.onEnded = onCameraEnded;
      if (cam.torchSupported()) { $('#torchBtn').hidden = false; }
      scanner = scanner || new Scanner($('#preview'), onCode);
      scanner.onIgnored = () => { $('#lastScan').textContent = 'Not an AWB: aim at the long barcode'; };
      await scanner.init(); scanner.start();
      if (state === 'review') setState('Check the items and save the result', 'orange');
      else setState(RTO ? 'Ready: scan the AWB of the returned parcel' : 'Ready: scan AWB or Order ID to start packing', 'idle');
    } catch (e) {
      const m = $('#camMsg');
      m.hidden = false; m.innerHTML = UI.esc(Camera.explain(e)) + '<br><button class="btn btn-dark" id="retryCam">Try camera again</button>';
      $('#retryCam').onclick = startCamera;
      setState('Camera not available', 'red');
    }
  }
  let torchOn = false;
  $('#torchBtn').onclick = async () => { try { torchOn = !torchOn; await cam.setTorch(torchOn); } catch (e) { UI.toast('Torch not available', 'red'); } };

  async function onCameraEnded() {
    if (state === 'recording') { UI.toast('Camera stopped unexpectedly. Saving what was recorded...', 'red', 6000); meta.note = 'Camera stopped unexpectedly'; await finish(); }
    else { startCamera(); }
  }
  document.addEventListener('visibilitychange', () => {
    if (state !== 'recording') return;
    if (document.hidden) meta.wasHidden = true;
    else UI.toast('Keep this screen open while packing. Recording may have paused while the app was hidden.', 'orange', 6000);
  });

  // ---------- scanning ----------
  // Tolerant match: ignores case, spaces and dashes; also accepts older/other wordings.
  const squash = s => String(s).toUpperCase().replace(/[^A-Z0-9]/g, '');
  const isComplete = c => { const n = squash(c); return n === squash(VMS_CONFIG.completeBarcode) || (VMS_CONFIG.completeAliases || []).some(a => n.includes(a)); };

  const sameOrder = c => { const n = squash(c); return !!order && (n === squash(order.awb) || n === squash(order.orderCode)); };

  function onCode(raw) {
    const code = raw.trim();
    if (!code) return;
    $('#lastScan').textContent = 'Read: ' + code;          // shows what the camera actually read
    if (isComplete(code)) {
      if (state === 'recording') { beep(true); finish(); }
      else UI.toast('Packing Complete code read, but no recording is active', 'orange');
      return;
    }
    if (state === 'recording') {
      // Scanning the same AWB / Order ID again finishes the recording.
      if (sameOrder(code)) {
        if ((Date.now() - lastStartAt) / 1000 < VMS_CONFIG.minToggleSec) return;   // scanner bounce, ignore
        beep(true); finish();
      } else UI.toast('Finish the current order first (scan its AWB again)', 'orange');
      return;
    }
    if (state === 'review') { UI.toast('Save the result of this parcel first', 'orange'); return; }
    if (state !== 'idle') return;
    beginOrder(code);
  }
  $('#manualForm').onsubmit = e => { e.preventDefault(); const v = $('#manualCode').value.trim(); $('#manualCode').value = ''; if (v) onCode(v); };

  function showOrder(o) {
    $('#orderCard').hidden = false;
    $('#fOrder').value = o.orderCode; $('#fAwb').value = o.awb; $('#fQty').value = o.totalQty || '-'; $('#fEmp').value = session.employeeId;
    $('#skuBody').innerHTML = o.itemsUnavailable
      ? '<tr><td colspan="3"><b>Item list not available yet</b> (the OMS has no items for this order yet). Check the parcel against the invoice.</td></tr>'
      : o.lines.map(l => `<tr><td><b>${UI.esc(l.sku)}</b></td><td>${UI.esc(l.name)}</td><td>${l.qty || ''}</td></tr>`).join('');
    $('#orderMeta').textContent = [o.shipper, o.city, o.paymentMode, o.status].filter(Boolean).join(' | ');
  }

  // Recording starts the moment the code is read, so the packer never waits for the lookup. If the order turns out to be
  // unknown, in the wrong warehouse, etc., the few seconds recorded are thrown away.
  async function discardStarted(recId) {
    clearInterval(timerInt);
    try { if (rec) await rec.stop(); } catch (e) { }
    rec = null; meta = null; recStartIso = null;
    try { await Storage.deleteRecording(recId); } catch (e) { }
    $('#recBadge').hidden = true; $('#doneTop').hidden = true; $('#scanBadge').hidden = false; $('#camwrap').classList.remove('recording');
  }

  // Starts the camera recording and the on-screen timer. Returns the new recording id.
  function startRec(mime) {
    const id = newId(); meta = null;
    rec = new Recorder(cam.stream, id, mime);
    rec.onError = onStorageError;
    rec.start();
    recStartIso = new Date().toISOString();
    $('#recBadge').hidden = false; $('#scanBadge').hidden = true; $('#camwrap').classList.add('recording');
    tick(); timerInt = setInterval(tick, 500);
    return id;
  }

  async function beginOrder(code) {
    state = 'starting';
    let openServerId = null, recId = null;
    try {
      $('#resultCard').hidden = true;
      if (!cam || !cam.live) throw new Error('Camera is not running. Allow camera access first.');
      const mime = Recorder.pickMime();
      if (mime === null) throw new Error('This browser cannot record video. Use Chrome on Android.');
      const sp = await Storage.checkSpace();
      if (!sp.ok) { beep(false); setState('Phone storage full', 'red'); UI.modal({ title: 'Storage full', html: `<p>${UI.esc(sp.message)}</p>` }); state = 'idle'; return; }

      // 1. start recording right now
      recId = startRec(mime);
      beep(true);
      setState('Checking ' + code + '...', 'orange');

      // 2. in the background of that: find the order and ask the server for permission
      try {
        const r = await Api.get('/orders/lookup/' + encodeURIComponent(code) + (RTO ? '?purpose=rto' : ''));
        const o = r.order;
        order = { orderCode: o.order_id, awb: o.awb, warehouse: o.warehouse, status: o.status, totalQty: o.total_qty,
          lines: (o.items || []).map(i => ({ sku: i.sku, name: i.name, qty: i.qty })), source: 'oms',
          itemsUnavailable: !!o.items_unavailable || !(o.items || []).length };
      } catch (e) {
        order = null; beep(false); await discardStarted(recId); state = 'idle';
        const nf = e.code === 'NOT_FOUND' || e.code === 'NO_AWB';
        setState(nf ? 'Order NOT found: ' + code : e.message, 'red'); UI.toast(e.message, 'red', 6000); return;
      }

      // server checks: warehouse, duplicate active recording, re-pack
      let srv;
      const startBody = { awb: order.awb, station: session.station, kind: RTO ? 'rto' : 'pack' };
      for (let again = true; again;) {
        again = false;
        try { srv = (await Api.post('/recordings/start', startBody)).recording; }
        catch (e) {
          if (e.code === 'ALREADY_PACKED') {
            beep(false);
            await discardStarted(recId); recId = null;          // no recording runs while the question is open
            setState('Already recorded: waiting for your answer', 'orange');
            const ok = await UI.confirmBox('Already recorded', `Order <b>${UI.esc(order.orderCode)}</b> already has ${e.extra.previous} ${RTO ? 'RTO' : 'packing'} video(s). Record again? The old video is kept.`, 'Record again');
            if (!ok) { setState('Ready: scan AWB to start packing', 'idle'); state = 'idle'; return; }
            recId = startRec(mime); beep(true);                 // the timer starts now
            setState('Recording ' + order.orderCode + '...', 'red');
            startBody.confirm_repack = true; again = true; continue;
          }
          beep(false); if (recId) await discardStarted(recId); setState(e.message, 'red');
          if (e.code === 'WRONG_WAREHOUSE') UI.modal({ title: 'Wrong warehouse', html: '<p>' + UI.esc(e.message) + '</p><p class="small muted">Do not pack it here.</p>' });
          else UI.toast(e.message, 'red', 6000);
          state = 'idle'; return;
        }
      }
      openServerId = srv.id;
      // for a return, show what was packed (the server has that list), not what the order says today
      if (RTO) order = Object.assign({}, order, { lines: srv.items, totalQty: srv.items.reduce((s, i) => s + i.qty, 0), itemsUnavailable: !srv.items.length, packed: srv.packed });

      // create metadata so an interrupted session can be recovered
      const now = new Date(recStartIso);
      meta = {
        id: recId, orderId: order.orderCode, awb: order.awb,
        sku: order.lines.map(l => l.sku).join(' | '), productName: order.lines.map(l => l.name).join(' | '), quantity: order.totalQty || 0,
        employeeId: session.employeeId, employeeName: session.name, warehouse: session.warehouse, station: session.station,
        startTime: now.toISOString(), endTime: null, durationSec: 0, mimeType: (mime || 'video/webm').split(';')[0],
        fileName: '', fileSize: 0, storageStatus: 'recording', source: 'oms', serverId: srv.id, serverStopped: false
      };
      if (RTO) Object.assign(meta, { kind: 'rto', rtoItems: srv.items, rtoPending: true });
      meta.fileName = Storage.buildFileName(meta, meta.mimeType);
      meta.mimeType = (rec.mr.mimeType || mime || 'video/webm').split(';')[0];
      meta.fileName = Storage.buildFileName(meta, meta.mimeType);
      await DB.put('recordings', meta);
      Storage.requestPersistence();

      state = 'recording'; lastStartAt = Date.now(); $('#doneTop').hidden = false;
      showOrder(order);
      if (RTO) $('#packedLine').innerHTML = order.packed
        ? `<b class="green">Packing video available</b>: ${UI.esc(order.packed.employee_name || '')}, ${UI.fmtDateTime(order.packed.started_at)}`
        : '<b class="orange">No packing video for this parcel.</b>';
      setState(`${RTO ? 'UNPACKING' : 'RECORDING'} ${order.orderCode}${order.totalQty ? ' · ' + order.totalQty + ' item(s)' : ''} - scan the same AWB again to finish`, 'red');
    } catch (e) {
      console.error(e); beep(false);
      // a start that failed after the server accepted it must not leave a phantom recording behind
      if (openServerId && state === 'starting') Api.post('/recordings/' + openServerId + '/fail').catch(() => {});
      if (recId) await discardStarted(recId);
      state = 'idle';
      setState('Could not start: ' + e.message, 'red'); UI.toast(e.message, 'red', 6000);
    }
  }

  async function onStorageError(err) {
    const full = err && err.name === 'QuotaExceededError';
    UI.toast(full ? 'PHONE STORAGE FULL. Recording stopped and saved.' : 'Storage error. Recording stopped and saved.', 'red', 8000);
    if (meta) meta.note = full ? 'Stopped: phone storage full' : 'Stopped: storage error';
    if (state === 'recording') finish();
  }

  // ---------- finish ----------
  async function finish() {
    if (state !== 'recording') return;
    state = 'saving';
    clearInterval(timerInt);
    $('#doneBtn').disabled = true; $('#doneTop').hidden = true;
    setState('Saving video... do not close this page', 'orange');
    let blob = null;
    try {
      await rec.stop();
      const end = new Date();
      meta.endTime = end.toISOString();
      meta.durationSec = Math.round((end - new Date(meta.startTime)) / 1000);
      Uploader.stopOnServer(meta).catch(() => { /* retried with the upload */ });      // runs alongside, not in front
      if (rec.error && !meta.note) meta.note = 'Storage error during recording';
      ({ meta, blob } = await Storage.finalizeFast(meta));
      beep(true);
    } catch (e) {
      console.error(e); meta.storageStatus = 'failed'; meta.error = e.message; await DB.put('recordings', meta);
    }
    const done = meta;
    $('#recBadge').hidden = true; $('#scanBadge').hidden = false; $('#camwrap').classList.remove('recording');
    $('#orderCard').hidden = true; $('#doneBtn').disabled = false;
    showResult(done);
    state = 'idle';
    setState('Done. Scan the next AWB or Order ID', 'idle');
    if (RTO && done.rtoPending && done.storageStatus !== 'failed') showRtoForm(done);
    // The packer is free to scan the next parcel now; the video goes to the cloud in the background.
    if (blob) backgroundUpload(done, blob);
  }

  async function backgroundUpload(m, blob) {
    await Storage.persistCopy(m, blob);
    try { await Uploader.upload(m, blob); }
    catch (e) { m.uploadError = e.message; await DB.put('recordings', m); UI.toast('Not uploaded yet: ' + e.message + '. It will retry automatically.', 'orange', 7000); }
    refreshUploadStatus();
    if (shownResultId === m.id) showResult(m);      // update the card if it is still on screen
  }
  $('#doneBtn').onclick = () => finish();
  $('#doneTop').onclick = () => finish();

  // Upload status line + retry loop (paused while a recording is running)
  async function refreshUploadStatus() {
    const n = await Uploader.pendingCount();
    $('#uploadStatus').textContent = n ? n + ' video(s) waiting to upload. They upload automatically when the connection is good.' : 'All videos are uploaded.';
    $('#uploadStatus').className = 'small ' + (n ? 'orange' : 'muted');
  }
  async function uploadLoop() { await Uploader.run(() => state !== 'recording' && state !== 'starting'); refreshUploadStatus(); }
  setInterval(uploadLoop, 45000);
  window.addEventListener('online', uploadLoop);

  // ---------- result ----------
  function showResult(m) {
    shownResultId = m.id;
    const c = $('#resultCard'); c.hidden = false;
    const ok = m.storageStatus === 'saved';
    c.className = 'card ' + (ok ? 'alert-green' : m.storageStatus === 'failed' ? 'alert-redbox' : 'alert-orange');
    const where = m.savedTo === 'cloud' ? 'Uploaded to cloud storage.' : m.storageStatus === 'pending' ? (m.uploadError ? 'Waiting to upload. It retries automatically; keep this phone online.' : 'Saved on the phone, uploading in the background. You can scan the next order.') : m.savedTo === 'folder' ? 'Saved to your POKONUT_VMS folder.' : m.savedTo === 'downloads' ? 'Download started. Check the Downloads folder / notification, then confirm below.' : '';
    c.innerHTML = `<h2>${UI.chip(m.storageStatus)} ${UI.esc(m.orderId)}</h2>
      <p class="small mono">${UI.esc(m.fileName)}</p>
      <p>${UI.fmtDuration(m.durationSec)} &middot; ${UI.fmtSize(m.fileSize)} &middot; AWB ${UI.esc(m.awb)}</p>
      <p class="small">${UI.esc(where)} ${m.note ? '<b>' + UI.esc(m.note) + '</b>' : ''} ${m.error ? '<b class="red">' + UI.esc(m.error) + '</b>' : ''}</p>
      <div class="btn-row" id="resActions"></div>`;
    const a = $('#resActions');
    const btn = (label, cls, fn) => { const b = document.createElement('button'); b.className = 'btn ' + cls; b.textContent = label; b.onclick = fn; a.appendChild(b); return b; };
    if (m.storageStatus === 'download_triggered') {
      btn('I can see the file', 'btn-green', async () => { await Storage.confirmDownloaded(m); showResult(m); });
      btn('Download again', 'btn-orange', async () => { const b = await Storage.getBlob(m); b ? Storage.triggerDownload(m.fileName, b) : UI.toast('No copy in app', 'red'); });
    }
    if (m.storageStatus === 'pending' || (m.storageStatus === 'failed' && m.fileSize > 0)) {
      btn('Save to phone', 'btn-orange', async () => { const b = await Storage.getBlob(m); if (!b) return UI.toast('No video data available', 'red'); showResult(await Storage.deliver(m, b, { interactive: true })); });
    }
    if (m.storageStatus !== 'failed') btn('Play', 'btn-grey', async () => { const b = await Storage.getBlob(m); b ? UI.playVideo(m, b) : UI.toast('No copy in app', 'red'); });
  }

  // ---------- RTO result ----------
  // The next parcel cannot be started until this is saved. It survives a reload (rtoPending is kept on the phone).
  function showRtoForm(m) {
    pending = m; state = 'review';
    setState('Check the items and save the result', 'orange');
    const f = $('#rtoForm'); f.hidden = false; f.reset();
    $('#rtoErr').textContent = '';
    $('#rtoTitle').textContent = 'What did you find in ' + m.orderId + '?';
    const items = m.rtoItems || [];
    $('#rtoNoList').hidden = items.length > 0;
    $('#rtoItems').innerHTML = items.map(i => `<fieldset class="rtoitem"><legend><b>${UI.esc(i.name || i.sku)}</b> <span class="muted small">${UI.esc(i.sku)} &middot; sent ${i.qty}</span></legend>
      <label>Received<input type="number" class="rtoQty" min="0" max="999" step="1" value="${i.qty}" required inputmode="numeric"></label>
      <label>Condition<select class="rtoCond"><option value="good">Good</option><option value="damaged">Damaged</option><option value="wrong">Wrong item</option></select></label></fieldset>`).join('');
    f.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }
  function closeRtoForm() {
    pending = null; state = 'idle'; $('#rtoForm').hidden = true;
    setState('Ready: scan the AWB of the returned parcel', 'idle');
  }
  if (RTO) $('#rtoForm').onsubmit = async e => {
    e.preventDefault();
    const m = pending, btn = $('#rtoForm button[type=submit]');
    const qty = [...document.querySelectorAll('.rtoQty')], cond = [...document.querySelectorAll('.rtoCond')];
    const body = { package: $('#rtoPackage').value, note: $('#rtoNote').value.trim(), items: qty.map((q, i) => ({ received: Number(q.value), condition: cond[i].value })) };
    if (!qty.length) body.contents_ok = $('#rtoContentsOk').checked;
    btn.disabled = true; $('#rtoErr').textContent = '';
    try {
      const r = await Api.post('/recordings/' + m.serverId + '/rto-result', body);
      m.rtoPending = false; await DB.put('recordings', m);
      UI.toast(r.outcome === 'ok' ? 'Saved: everything is fine' : 'Saved: marked as a PROBLEM', r.outcome === 'ok' ? 'green' : 'orange', 5000);
      closeRtoForm();
    } catch (ex) {
      // the recording no longer exists or was cancelled on the server: nothing can be saved against it
      if (ex.status === 404 || ex.code === 'BAD_STATE') { m.rtoPending = false; await DB.put('recordings', m); UI.toast(ex.message, 'red', 8000); closeRtoForm(); }
      else $('#rtoErr').textContent = ex.message;
    }
    btn.disabled = false;
  };
  async function restorePendingRto() {
    const m = (await DB.all('recordings')).find(r => r.rtoPending && r.storageStatus !== 'recording' && r.storageStatus !== 'failed' && r.employeeId === session.employeeId);
    if (m) showRtoForm(m);
  }

  // ---------- recovery ----------
  async function showRecovery() {
    const list = (await Storage.findUnfinished()).filter(r => !meta || r.id !== meta.id || state === 'idle');
    const card = $('#recoverCard'); card.hidden = !list.length;
    $('#recoverList').innerHTML = '';
    list.forEach(r => {
      const row = document.createElement('div'); row.className = 'row-between recrow';
      row.innerHTML = `<div><b>${UI.esc(r.orderId)}</b> <span class="muted small">AWB ${UI.esc(r.awb)} &middot; started ${UI.fmtDateTime(r.startTime)}</span></div>`;
      const b = document.createElement('button'); b.className = 'btn btn-orange'; b.textContent = 'Recover';
      b.onclick = async () => {
        b.disabled = true; b.textContent = 'Recovering...';
        const { meta: m, blob } = await Storage.finalize(r, { recovered: true });
        if (blob) await Storage.deliver(m, blob, { interactive: true });
        UI.toast(blob ? 'Recovered ' + m.orderId : 'Nothing could be recovered for ' + m.orderId, blob ? 'green' : 'red');
        showResult(m); showRecovery();
        if (RTO && m.rtoPending && blob && state === 'idle') showRtoForm(m);
      };
      row.appendChild(b); $('#recoverList').appendChild(row);
    });
  }

  // ---------- go ----------
  (async () => {
    await DB.open();
    uploadLoop();
    await showRecovery();
    if (RTO) await restorePendingRto();
    startCamera();
  })();
})();
