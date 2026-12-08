// Plays archived videos from this PC. The backend hands out short-lived signed links
// (…/v/<id>?exp=…&sig=…); this server checks the signature, then streams the file with
// Range support so the video can be scrubbed. Expose it with a Cloudflare Tunnel (HTTPS).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config, requireConfig } from './config.js';
import { api as defaultApi } from './api.js';
import { verifyArchiveToken } from './token.js';
import { safeJoin } from './paths.js';

const TYPES = { '.mp4': 'video/mp4', '.webm': 'video/webm' };

export function createPlayer({ api = defaultApi, root = config.root, secret = config.playSecret } = {}) {
  const cache = new Map();   // id -> { path, until }
  async function locate(id) {
    const hit = cache.get(id);
    if (hit && hit.until > Date.now()) return hit.path;
    const r = await api.one(id);
    if (r.status !== 'archived' || !r.archive_path) return null;
    cache.set(id, { path: r.archive_path, until: Date.now() + 5 * 60000 });
    return r.archive_path;
  }
  const end = (res, code, msg) => { res.writeHead(code, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' }); res.end(msg); };

  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://x');
      const m = /^\/v\/(\d+)$/.exec(url.pathname);
      if (req.method === 'GET' && url.pathname === '/health') return end(res, 200, 'ok');
      if (!m || !['GET', 'HEAD'].includes(req.method)) return end(res, 404, 'Not found');
      const id = Number(m[1]);
      if (!verifyArchiveToken(secret, id, url.searchParams.get('exp'), url.searchParams.get('sig'))) return end(res, 403, 'This link is invalid or has expired. Open the video again from search.');
      const rel = await locate(id);
      if (!rel) return end(res, 404, 'Video is not on the archive drive');
      const file = safeJoin(root, rel);
      let st; try { st = fs.statSync(file); } catch { return end(res, 404, 'File not found on the archive drive'); }

      const headers = { 'Content-Type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, no-store', 'Content-Disposition': `inline; filename="${path.basename(file)}"` };
      let start = 0, stop = st.size - 1, code = 200;
      const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
      if (range && (range[1] || range[2])) {
        if (range[1]) { start = Number(range[1]); if (range[2]) stop = Math.min(Number(range[2]), st.size - 1); }
        else { start = Math.max(0, st.size - Number(range[2])); }             // suffix range: last N bytes
        if (start > stop || start >= st.size) { res.writeHead(416, { 'Content-Range': `bytes */${st.size}` }); return res.end(); }
        code = 206; headers['Content-Range'] = `bytes ${start}-${stop}/${st.size}`;
      }
      headers['Content-Length'] = stop - start + 1;
      res.writeHead(code, headers);
      if (req.method === 'HEAD') return res.end();
      fs.createReadStream(file, { start, end: stop }).on('error', () => res.destroy()).pipe(res);
    } catch (e) { if (e.status === 404) return end(res, 404, 'Video not found'); console.error(new Date().toISOString(), 'player error:', e.message); if (!res.headersSent) end(res, 500, 'Something went wrong'); else res.destroy(); }
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  requireConfig(['BACKEND_URL', 'ARCHIVE_API_KEY', 'ARCHIVE_ROOT', 'ARCHIVE_PLAY_SECRET']);
  createPlayer().listen(config.playPort, '127.0.0.1', () => console.log(`Archive player on http://127.0.0.1:${config.playPort} (put a Cloudflare Tunnel in front of it)`));
}
