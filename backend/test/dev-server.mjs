// Local demo: in-memory Postgres + fake KwikShip. NOT for production.
import { newDb } from 'pg-mem';
import { readFileSync } from 'node:fs';
import bcrypt from 'bcryptjs';
process.env.JWT_SECRET = 'dev-secret-dev-secret-dev-secret-1234';
process.env.ARCHIVE_API_KEY = 'dev-archive-key-1234567890';
process.env.ARCHIVE_AFTER_HOURS = process.env.ARCHIVE_AFTER_HOURS || '0';     // demo: archive immediately
process.env.ARCHIVE_PLAY_SECRET = 'dev-play-secret-1234567890';
process.env.ARCHIVE_PLAY_BASE_URL = 'http://127.0.0.1:8787';
const { setPool, query } = await import('../src/db.js');
const { buildApp } = await import('../src/app.js');
const db = newDb(); const { Pool } = db.adapters.createPg(); setPool(new Pool());
await query(readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
const h = await bcrypt.hash('demo-pass-123', 8);
await query("INSERT INTO users (username,name,role,warehouse,password_hash) VALUES ('demo','Demo Packer','packer','BANGALORE',$1),('boss','Demo Admin','admin','BANGALORE',$1)", [h]);
// ---- demo data: 3 packers + 1 viewer, ~10 days of recordings in all statuses ----
await query("INSERT INTO users (username,name,role,warehouse,password_hash) VALUES ('ravi','Ravi Kumar','packer','BANGALORE',$1),('sita','Sita Devi','packer','BANGALORE',$1),('arun','Arun S','packer','PINJORE',$1),('viewer1','Support Viewer','viewer','BANGALORE',$1)", [h]);
{
  let n = 1000;
  const pick = [[3, 'Ravi Kumar', 'BANGALORE'], [4, 'Sita Devi', 'BANGALORE'], [5, 'Arun S', 'PINJORE']];
  for (let day = 0; day < 10; day++) for (const [uid, name, wh] of pick) for (let k = 0; k < 3 + ((day + uid) % 4); k++) {
    n++;
    const started = new Date(Date.now() - day * 86400000 - (k * 37 + uid * 11) * 60000 - 3600000);
    const dur = 40 + ((n * 7) % 90);
    const status = day === 0 ? 'in_r2' : 'archived';
    await query(`INSERT INTO recordings (order_id, awb, user_id, employee_name, warehouse, station, version, started_at, ended_at, duration_sec, file_size, status, r2_key, archive_path, uploaded_at, archived_at)
      VALUES ($1,$2,$3,$4,$5,$6,1,$7,$8,$9,$10,$11,$12,$13,$8,$14)`,
      ['#RM' + n, 'AWB' + (900000 + n), uid, name, wh, 'PS-0' + (1 + (n % 4)), started.toISOString(), new Date(started.getTime() + dur * 1000).toISOString(), dur, 4000000 + n * 1000, status,
        status === 'in_r2' ? `videos/${wh}/seed/RM${n}.mp4` : null, status === 'archived' ? `${wh}/seed/RM${n}.mp4` : null, status === 'archived' ? new Date().toISOString() : null]);
  }
  const old = new Date(Date.now() - 3 * 3600000).toISOString();
  await query("INSERT INTO recordings (order_id, awb, user_id, employee_name, warehouse, station, started_at, status) VALUES ('#RM7001','AWB907001',3,'Ravi Kumar','BANGALORE','PS-02',$1,'stopped'),('#RM7002','AWB907002',4,'Sita Devi','BANGALORE','PS-03',$1,'failed'),('#RM7003','AWB907003',3,'Ravi Kumar','BANGALORE','PS-01',$1,'recording')", [old]);
}

const lookup = async c => ['DEMO1001', '#RM1001'].includes(c.toUpperCase()) ? { awb: 'DEMO1001', order_id: '#RM1001', warehouse: 'BANGALORE', status: 'unfulfilled', items: [{ sku: 'COCO-OIL-500', name: 'Coconut Oil 500ml', qty: 2 }, { sku: 'HONEY-250', name: 'Honey 250g', qty: 1 }], total_qty: 3 }
  : ['PNJ2002'].includes(c.toUpperCase()) ? { awb: 'PNJ2002', order_id: '#RM2002', warehouse: 'PINJORE', status: 'unfulfilled', items: [{ sku: 'X', name: 'Other', qty: 1 }], total_qty: 1 } : null;
const objects = new Map();   // fake R2 in memory; videos PUT to /fake-r2/<key>
const r2 = {
  presignPut: async key => 'http://127.0.0.1:8091/fake-r2/' + key,
  presignGet: async key => 'http://127.0.0.1:8091/fake-r2/' + key,
  head: async key => objects.has(key) ? { size: objects.get(key).length } : null
};
const app = await buildApp({ lookup, r2, logger: false });
app.addContentTypeParser(/^video\/.*/, { parseAs: 'buffer' }, (req, body, done) => done(null, body));
app.put('/fake-r2/*', async (req, reply) => { objects.set(req.params['*'], req.body); return reply.code(200).send(''); });
app.delete('/fake-r2/*', async (req, reply) => { objects.delete(req.params['*']); return reply.code(204).send(); });
app.get('/fake-r2/*', async (req, reply) => reply.type('video/webm').send(objects.get(req.params['*'])));
await app.listen({ port: 8091, host: '127.0.0.1' });
console.log('demo on http://127.0.0.1:8091');
