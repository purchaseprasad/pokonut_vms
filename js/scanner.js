/* Barcode scanner. Uses the browser's built-in BarcodeDetector (fast, Android Chrome)
   and falls back to ZXing (bundled in js/lib) where it is missing.
   It reads frames from the SAME live camera preview that is being recorded. */
class Scanner {
  // An AWB / Order ID is letters, digits and # _ - . / only. Long codes full of | or \ (the square code on Flipkart labels) are not.
  static usable(text) { return /^[A-Za-z0-9#_\-./]{3,80}$/.test(String(text || '').trim()); }
  static is2D(format) { return /qr|matrix|aztec|pdf/i.test(String(format || '')); }

  constructor(videoEl, onCode) {
    this.video = videoEl; this.onCode = onCode;
    this.running = false; this.paused = false;
    this.last = ''; this.lastAt = 0;
    this.engine = '';
  }

  async init() {
    const wanted = ['code_128', 'code_39', 'code_93', 'ean_13', 'ean_8', 'upc_a', 'upc_e', 'itf', 'codabar', 'qr_code', 'data_matrix'];
    if ('BarcodeDetector' in window) {
      try {
        const sup = await BarcodeDetector.getSupportedFormats();
        const formats = wanted.filter(f => sup.includes(f));
        if (formats.length) { this.detector = new BarcodeDetector({ formats }); this.engine = 'BarcodeDetector'; return; }
      } catch (e) { }
    }
    if (!window.ZXing) await new Promise((res, rej) => { const s = document.createElement('script'); s.src = 'js/lib/zxing.min.js'; s.onload = res; s.onerror = () => rej(new Error('ZXing failed to load')); document.head.appendChild(s); });
    const Z = window.ZXing, F = Z.BarcodeFormat, hints = new Map();
    hints.set(Z.DecodeHintType.POSSIBLE_FORMATS, [F.CODE_128, F.CODE_39, F.CODE_93, F.EAN_13, F.EAN_8, F.UPC_A, F.UPC_E, F.ITF, F.CODABAR, F.QR_CODE, F.DATA_MATRIX]);
    hints.set(Z.DecodeHintType.TRY_HARDER, true);
    this.reader = new Z.MultiFormatReader(); this.reader.setHints(hints);
    this.canvas = document.createElement('canvas'); this.ctx = this.canvas.getContext('2d', { willReadFrequently: true });
    this.engine = 'ZXing';
  }

  start() { if (this.running) return; this.running = true; this._tick(); }
  stop() { this.running = false; clearTimeout(this._t); }

  async _scanOnce() {
    const v = this.video;
    if (v.readyState < 2 || !v.videoWidth) return null;
    if (this.detector) {
      // Several codes can be in view (Flipkart labels carry a square code and two long barcodes): take a usable long barcode first.
      const found = (await this.detector.detect(v)).map(x => ({ text: x.rawValue, format: x.format })).filter(x => x.text);
      const ok = found.filter(x => Scanner.usable(x.text)).sort((a, b) => Scanner.is2D(a.format) - Scanner.is2D(b.format));
      if (!ok.length && found.length) this._ignored(found[0].text);
      return ok[0] || null;
    }
    const scale = Math.min(1, 960 / v.videoWidth);
    this.canvas.width = Math.round(v.videoWidth * scale); this.canvas.height = Math.round(v.videoHeight * scale);
    this.ctx.drawImage(v, 0, 0, this.canvas.width, this.canvas.height);
    const Z = window.ZXing;
    try {
      const bmp = new Z.BinaryBitmap(new Z.HybridBinarizer(new Z.HTMLCanvasElementLuminanceSource(this.canvas)));
      const r = this.reader.decode(bmp);
      const out = { text: r.getText(), format: String(r.getBarcodeFormat()) };
      if (!Scanner.usable(out.text)) { this._ignored(out.text); return null; }
      return out;
    } catch (e) { return null; }       // NotFoundException = nothing in this frame
  }

  _ignored(text) {
    const now = Date.now();
    if (this.onIgnored && (text !== this.ignoredLast || now - (this.ignoredAt || 0) > 3000)) { this.ignoredLast = text; this.ignoredAt = now; this.onIgnored(text); }
  }

  async _tick() {
    if (!this.running) return;
    if (!this.paused) {
      try {
        const r = await this._scanOnce();
        if (r && r.text) {
          const now = Date.now();
          if (r.text !== this.last || now - this.lastAt > 3000) { this.last = r.text; this.lastAt = now; this.onCode(r.text.trim(), r.format); }
          else this.lastAt = now;
        }
      } catch (e) { /* keep scanning */ }
    }
    this._t = setTimeout(() => this._tick(), this.detector ? 120 : 220);
  }
}
