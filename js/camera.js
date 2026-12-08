/* Camera + MediaRecorder.
   Video is written to IndexedDB in 1-second chunks, so an unexpected browser close
   loses at most about a second. No audio is captured. */

class Camera {
  constructor(videoEl) { this.video = videoEl; this.stream = null; this.wake = null; this.onEnded = null; }

  static explain(err) {
    const n = err && err.name;
    if (!window.isSecureContext) return 'Camera needs a secure connection. Open the app with https:// (or http://localhost). See README.';
    if (n === 'NotAllowedError' || n === 'SecurityError' || n === 'PermissionDeniedError')
      return 'CAMERA ACCESS DENIED. Tap the lock icon next to the web address, set Camera to "Allow", then reload this page. Packing cannot start without the camera.';
    if (n === 'NotFoundError' || n === 'DevicesNotFoundError') return 'No camera was found on this phone.';
    if (n === 'NotReadableError' || n === 'TrackStartError') return 'The camera is being used by another app. Close other camera apps and try again.';
    if (n === 'OverconstrainedError') return 'This camera does not support the requested video quality.';
    return 'Could not start the camera: ' + ((err && err.message) || err);
  }

  async start() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw Object.assign(new Error('getUserMedia not available'), { name: window.isSecureContext ? 'NotSupportedError' : 'SecurityError' });
    const v = VMS_CONFIG.video;
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: 'environment' }, width: { ideal: v.width }, height: { ideal: v.height }, frameRate: { ideal: v.frameRate } }
    });
    this.video.srcObject = this.stream;
    this.video.muted = true; this.video.setAttribute('playsinline', '');
    await this.video.play().catch(() => { });
    this.stream.getVideoTracks()[0].addEventListener('ended', () => this.onEnded && this.onEnded());
    this._keepAwake();
    return this.stream;
  }

  async _keepAwake() {
    try { if ('wakeLock' in navigator) this.wake = await navigator.wakeLock.request('screen'); } catch (e) { }
    if (!this._vis) { this._vis = () => { if (document.visibilityState === 'visible' && this.stream) this._keepAwake(); }; document.addEventListener('visibilitychange', this._vis); }
  }

  get live() { const t = this.stream && this.stream.getVideoTracks()[0]; return !!t && t.readyState === 'live'; }

  torchSupported() { const t = this.stream && this.stream.getVideoTracks()[0]; const c = t && t.getCapabilities && t.getCapabilities(); return !!(c && c.torch); }
  async setTorch(on) { const t = this.stream.getVideoTracks()[0]; await t.applyConstraints({ advanced: [{ torch: !!on }] }); }

  stop() {
    if (this.stream) this.stream.getTracks().forEach(t => t.stop());
    this.stream = null; this.video.srcObject = null;
    if (this.wake) { this.wake.release().catch(() => { }); this.wake = null; }
    if (this._vis) { document.removeEventListener('visibilitychange', this._vis); this._vis = null; }
  }
}

class Recorder {
  // MP4 where the browser supports it (Chrome 126+), otherwise WebM.
  static pickMime() {
    if (typeof MediaRecorder === 'undefined') return null;
    const list = ['video/mp4;codecs=avc1.42E01E', 'video/mp4;codecs=avc1', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];
    return list.find(t => MediaRecorder.isTypeSupported(t)) || '';
  }

  constructor(stream, recId, mime) {
    this.stream = stream; this.recId = recId; this.mime = mime;
    this.seq = 0; this.queue = Promise.resolve(); this.error = null;
    this.onError = null; this.startedAt = 0;
  }

  start() {
    const opts = { videoBitsPerSecond: VMS_CONFIG.video.bitsPerSecond };
    if (this.mime) opts.mimeType = this.mime;
    this.mr = new MediaRecorder(this.stream, opts);
    this.mr.ondataavailable = e => {
      if (!e.data || !e.data.size) return;
      const seq = this.seq++, blob = e.data, t = Date.now();
      this.queue = this.queue.then(() => DB.put('chunks', { recId: this.recId, seq, blob, t })).catch(err => {
        if (this.error) return;
        this.error = err;
        if (this.onError) this.onError(err);
      });
    };
    this.mr.onerror = e => { this.error = this.error || e.error || new Error('Recorder error'); if (this.onError) this.onError(this.error); };
    this.startedAt = Date.now();
    this.mr.start(VMS_CONFIG.chunkMs);
  }

  // Resolves once the last chunk is safely in IndexedDB.
  stop() {
    return new Promise(resolve => {
      const done = () => this.queue.then(resolve, resolve);
      if (!this.mr || this.mr.state === 'inactive') return done();
      this.mr.onstop = done;
      try { this.mr.requestData(); } catch (e) { }
      this.mr.stop();
    });
  }
}
