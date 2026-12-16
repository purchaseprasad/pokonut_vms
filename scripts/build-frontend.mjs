// Builds the website for Netlify: copies only the public web files into dist/ and points them at the API server.
// Netlify setting: API_BASE_URL = the address of the backend (for example https://pokonut-vms.onrender.com).
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';

const api = (process.env.API_BASE_URL || '').trim().replace(/\/$/, '');
if (!api) console.warn('WARNING: API_BASE_URL is not set. The site will look for the API on its own address and nothing will work.');
else if (!/^https:\/\//.test(api)) { console.error('API_BASE_URL must start with https://'); process.exit(1); }

rmSync('dist', { recursive: true, force: true });
mkdirSync('dist');
for (const f of readdirSync('.')) if (f.endsWith('.html')) cpSync(f, 'dist/' + f);   // pages
for (const d of ['css', 'js', 'assets']) cpSync(d, 'dist/' + d, { recursive: true });
cpSync('_headers', 'dist/_headers');

const cfg = 'dist/js/config.js';
const src = readFileSync(cfg, 'utf8');
const out = src.replace(/api:\s*\{\s*baseUrl:\s*'[^']*'\s*\}/, `api: { baseUrl: ${JSON.stringify(api)} }`);
if (out === src && api) { console.error('Could not find the api baseUrl line in js/config.js'); process.exit(1); }
writeFileSync(cfg, out);
console.log('Built dist/ for API ' + (api || '(same address)'));
