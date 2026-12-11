/* Saving videos to the phone + free-space checks + recovery.
   Android Chrome cannot write into a chosen folder (File System Access API is desktop only),
   so there the video goes to the Downloads folder. A copy is also kept inside the app
   (IndexedDB) until the user deletes it. */
const Storage = (() => {
  const pad = n => String(n).padStart(2, '0');
  const clean = s => String(s || 'NA').replace(/[^A-Za-z0-9-]/g, '');

  function extFor(mime) { return /mp4/i.test(mime) ? 'mp4' : 'webm'; }

  // POKONUT_BANGALORE_ORDERID_AWB_YYYYMMDD_HHMMSS.mp4
  function buildFileName(meta, mime) {
    const d = new Date(meta.startTime);
    const stamp = d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) + '_' + pad(d.getHours()) + pad(d.getMinutes()) + pad(d.getSeconds());
    return ['POKONUT', clean(meta.warehouse), clean(meta.orderId), clean(meta.awb), stamp].join('_') + '.' + extFor(mime || meta.mimeType);
  }

  // ---------- free space ----------
  async function space() {
    if (!navigator.storage || !navigator.storage.estimate) return null;
    const e = await navigator.storage.estimate();
    return { usage: e.usage || 0, quota: e.quota || 0, free: (e.quota || 0) - (e.usage || 0) };
  }
  async function checkSpace() {
    const s = await space();
    if (s && s.quota && s.free < VMS_CONFIG.minFreeBytes)
      return { ok: false, message: `Phone storage is almost full (${UI.fmtSize(s.free)} free). Free up space or delete saved videos from History, then try again.`, space: s };
    return { ok: true, space: s };
  }
  async function requestPersistence() { try { if (navigator.storage && navigator.storage.persist) await navigator.storage.persist(); } catch (e) { } }

  // ---------- folder (desktop Chrome only) ----------
  const folderSupported = () => typeof window.showDirectoryPicker === 'function';

  async function chooseFolder() {
    const root = await window.showDirectoryPicker({ mode: 'readwrite', id: 'pokonut-vms' });
    await DB.setKV('folderHandle', root);
    return root;
  }
  async function getFolder(interactive) {
    if (!folderSupported()) return null;
    const root = await DB.getKV('folderHandle');
    if (!root) return null;
    let p = await root.queryPermission({ mode: 'readwrite' });
    if (p !== 'granted' && interactive) p = await root.requestPermission({ mode: 'readwrite' });
    if (p !== 'granted') return null;
    return root.name === VMS_CONFIG.folderName ? root : root.getDirectoryHandle(VMS_CONFIG.folderName, { create: true });
  }
  async function fileExists(dir, name) { try { await dir.getFileHandle(name); return true; } catch (e) { return false; } }

  async function saveToFolder(meta, blob, interactive) {
    const dir = await getFolder(interactive);
    if (!dir) return { ok: false, reason: 'no-folder' };
    let name = meta.fileName, n = 1;
    while (await fileExists(dir, name)) name = meta.fileName.replace(/(\.\w+)$/, `_${++n}$1`);   // never overwrite
    const fh = await dir.getFileHandle(name, { create: true });
    const w = await fh.createWritable();
    await w.write(blob); await w.close();
    const written = await fh.getFile();
    if (written.size !== blob.size) throw new Error('Saved file size does not match (disk full?)');
    return { ok: true, fileName: name, where: 'folder' };
  }

  // ---------- download (works everywhere) ----------
  function triggerDownload(name, blob) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a'); a.href = url; a.download = name; a.style.display = 'none';
    document.body.appendChild(a); a.click();
    setTimeout(() => { a.remove(); URL.revokeObjectURL(url); }, 60000);
  }

  async function getBlob(meta) {
    const v = await DB.get('videos', meta.id);
    if (v && v.blob) return v.blob;
    const chunks = await DB.getChunks(meta.id);
    if (chunks.length) return new Blob(chunks.map(c => c.blob), { type: meta.mimeType });
    return null;
  }

  // Deliver a video: folder if possible, else download. Returns the updated meta.
  async function deliver(meta, blob, { interactive = false } = {}) {
    try {
      const r = await saveToFolder(meta, blob, interactive);
      if (r.ok) { meta.fileName = r.fileName; meta.storageStatus = 'saved'; meta.savedTo = 'folder'; meta.savedAt = new Date().toISOString(); await DB.put('recordings', meta); return meta; }
    } catch (e) { console.warn('Folder save failed, using download', e); }
    triggerDownload(meta.fileName, blob);
    meta.storageStatus = 'download_triggered'; meta.savedTo = 'downloads'; await DB.put('recordings', meta);
    return meta;
  }

  async function confirmDownloaded(meta) { meta.storageStatus = 'saved'; meta.savedAt = new Date().toISOString(); await DB.put('recordings', meta); return meta; }

  // ---------- finalize (after stop OR after crash recovery) ----------
  // Joins chunks into one video, keeps a copy in the app, then delivers it to the phone.
  async function finalize(meta, { recovered = false } = {}) {
    const chunks = await DB.getChunks(meta.id);
    if (!chunks.length) { meta.storageStatus = 'failed'; meta.error = 'No video data was captured.'; await DB.put('recordings', meta); return { meta, blob: null }; }
    const blob = new Blob(chunks.map(c => c.blob), { type: meta.mimeType });
    if (recovered) { meta.recovered = true; meta.endTime = new Date(chunks[chunks.length - 1].t).toISOString(); meta.durationSec = Math.max(0, Math.round((chunks[chunks.length - 1].t - new Date(meta.startTime).getTime()) / 1000)); }
    meta.fileSize = blob.size;
    meta.fileName = buildFileName(meta, meta.mimeType);
    meta.storageStatus = 'pending';
    await DB.put('recordings', meta);
    try { await DB.put('videos', { id: meta.id, blob }); await DB.deleteChunks(meta.id); meta.localCopy = true; }
    catch (e) { meta.localCopy = false; meta.error = 'Could not keep an in-app copy (storage full).'; }
    await DB.put('recordings', meta);
    return { meta, blob };
  }

  // Fast version used when the packer scans to finish: only joins the chunks and notes the details, so the screen is free
  // at once. The chunks stay in the app until persistCopy() has stored the joined video, so nothing can be lost in between.
  async function finalizeFast(meta) {
    const chunks = await DB.getChunks(meta.id);
    if (!chunks.length) { meta.storageStatus = 'failed'; meta.error = 'No video data was captured.'; await DB.put('recordings', meta); return { meta, blob: null }; }
    const blob = new Blob(chunks.map(c => c.blob), { type: meta.mimeType });
    meta.fileSize = blob.size;
    meta.fileName = buildFileName(meta, meta.mimeType);
    meta.storageStatus = 'pending';
    meta.localCopy = false;
    await DB.put('recordings', meta);
    return { meta, blob };
  }

  // Background step after finalizeFast: keep one joined copy for retries, then drop the small chunks.
  async function persistCopy(meta, blob) {
    try { await DB.put('videos', { id: meta.id, blob }); await DB.deleteChunks(meta.id); meta.localCopy = true; }
    catch (e) { meta.localCopy = false; meta.error = 'Could not keep an in-app copy (storage full).'; }
    await DB.put('recordings', meta);
  }

  // Find recordings that were never finished (browser closed / phone died).
  const findUnfinished = () => DB.byIndex('recordings', 'status', 'recording');

  async function deleteRecording(id) { await DB.del('videos', id); await DB.deleteChunks(id); await DB.del('recordings', id); }

  return { buildFileName, extFor, space, checkSpace, requestPersistence, folderSupported, chooseFolder, getFolder, deliver, confirmDownloaded, getBlob, finalize, finalizeFast, persistCopy, findUnfinished, deleteRecording, triggerDownload };
})();
