// Tiny static server for local use / testing. Run:  node server.js  [port]
// Camera works on http://localhost only. For phones use HTTPS (see README).
const http = require('http'), fs = require('fs'), path = require('path');
const port = +process.argv[2] || 8080, root = __dirname;
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.csv': 'text/csv', '.svg': 'image/svg+xml', '.json': 'application/json', '.png': 'image/png' };
http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]); if (p === '/') p = '/index.html';
  const f = path.join(root, path.normalize(p));
  if (!f.startsWith(root)) { res.writeHead(403); return res.end(); }
  fs.readFile(f, (e, d) => {
    if (e) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': (types[path.extname(f)] || 'application/octet-stream') + '; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(d);
  });
}).listen(port, '0.0.0.0', () => console.log('POKONUT VMS on http://localhost:' + port));
