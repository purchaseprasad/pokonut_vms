/* Uploads finished videos to cloud storage (Cloudflare R2) through the backend.
   The phone keeps its copy until the server has verified the file, then frees space after a few days. */
const Uploader = (() => {
  let running = false;

  // Tell the server the recording ended (needed before upload). Safe to repeat.
  const stopping = new Map();       // one stop request per recording, even if called twice at once
  function stopOnServer(m) {
    if (!m.serverId || m.serverStopped) return Promise.resolve();
    if (stopping.has(m.id)) return stopping.get(m.id);
    const p = (async () => {
      try {
        await Api.post('/recordings/' + m.serverId + '/stop', { ended_at: m.endTime });
        m.serverStopped = true;
      } catch (e) {
        if (e.code === 'NOT_RECORDING') m.serverStopped = true;
        else throw e;
      } finally { stopping.delete(m.id); }
    })();
    stopping.set(m.id, p);
    return p;
  }

  function markUploaded(m) {
    m.storageStatus = 'saved'; m.savedTo = 'cloud'; m.uploadedAt = new Date().toISOString(); m.savedAt = m.uploadedAt;
    return DB.put('recordings', m);
  }

  // Upload one recording. Throws on failure; the recording stays 'pending' and is retried.
  const inflight = new Set();       // recordings being uploaded right now (the background upload and the retry loop must not double up)

  // `knownBlob` is passed when the video was just recorded, so it need not be read back from storage.
  async function upload(m, knownBlob) {
    if (inflight.has(m.id)) return;
    inflight.add(m.id);
    try { await doUpload(m, knownBlob); } finally { inflight.delete(m.id); }
  }

  async function doUpload(m, knownBlob) {
    await stopOnServer(m);
    const blob = knownBlob || await Storage.getBlob(m);
    if (!blob) throw new Error('video data not found on this phone');
    const type = (m.mimeType || blob.type || 'video/mp4').split(';')[0];
    let u;
    try { u = await Api.post('/recordings/' + m.serverId + '/upload-url', { content_type: type, size: blob.size }); }
    catch (e) {
      if (e.code === 'BAD_STATE' && e.extra.status === 'in_r2') { await markUploaded(m); return; }   // reply was lost last time
      throw e;
    }
    let res;
    try { res = await fetch(u.url, { method: 'PUT', headers: { 'Content-Type': u.content_type }, body: blob }); }
    catch (e) { throw new Error('network error while uploading'); }
    if (!res.ok) throw new Error('storage refused the upload (' + res.status + ')');
    await Api.post('/recordings/' + m.serverId + '/uploaded', { size: blob.size });   // server checks the file really arrived
    await markUploaded(m);
  }

  const waiting = r => r.serverId && !r.uploadedAt && r.fileSize > 0 && r.endTime && (r.storageStatus === 'pending' || r.storageStatus === 'failed');

  async function pendingCount() { return (await DB.all('recordings')).filter(waiting).length; }

  // Free phone space for videos the server has confirmed, once they are old enough.
  async function cleanupOld() {
    const cutoff = Date.now() - (VMS_CONFIG.keepLocalDays || 2) * 86400000;
    for (const r of await DB.all('recordings')) {
      if (r.uploadedAt && r.localCopy !== false && new Date(r.uploadedAt).getTime() < cutoff) {
        await DB.del('videos', r.id); r.localCopy = false; await DB.put('recordings', r);
      }
    }
  }

  // Retry everything that is waiting. canRun() lets the packing page pause uploads while recording.
  async function run(canRun = () => true) {
    if (running) return; running = true;
    try {
      for (const r of (await DB.all('recordings')).filter(waiting)) {
        if (!canRun() || !navigator.onLine) break;
        try { await upload(r); } catch (e) { console.warn('upload retry later:', r.id, e.message); r.uploadError = e.message; await DB.put('recordings', r); }
      }
      await cleanupOld();
    } finally { running = false; }
  }

  return { upload, run, stopOnServer, pendingCount };
})();
