import Fastify from 'fastify';
import cors from '@fastify/cors';
import jwt from '@fastify/jwt';
import fstatic from '@fastify/static';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import { config } from './config.js';
import authRoutes from './routes/auth.js';
import orderRoutes, { flipkartRoutes } from './routes/orders.js';
import recordingRoutes from './routes/recordings.js';
import archiveRoutes from './routes/archive.js';
import userRoutes from './routes/users.js';
import { query } from './db.js';
import { createR2 } from './r2.js';

export async function buildApp({ lookup, r2, logger = true } = {}) {
  const app = Fastify({ logger, trustProxy: true });
  await app.register(cors, { origin: config.corsOrigin === '*' ? true : config.corsOrigin.split(','), methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'], maxAge: 86400 });
  await app.register(jwt, { secret: config.jwtSecret, sign: { expiresIn: '12h' } });

  app.decorate('authenticate', async (req, reply) => {
    try { await req.jwtVerify(); } catch { return reply.code(401).send({ error: { code: 'UNAUTHORIZED', message: 'Please log in again' } }); }
    // A disabled account stops working at once, not when its 12-hour token expires; role/warehouse changes apply too.
    const u = (await query('SELECT role, warehouse, name, active FROM users WHERE id = $1', [req.user.id])).rows[0];
    if (!u || !u.active) return reply.code(401).send({ error: { code: 'UNAUTHORIZED', message: 'This account is disabled. Ask the admin.' } });
    Object.assign(req.user, { role: u.role, warehouse: u.warehouse, name: u.name });
  });
  app.decorate('requireRole', (...roles) => async (req, reply) => {
    if (!roles.includes(req.user.role)) reply.code(403).send({ error: { code: 'FORBIDDEN', message: 'Not allowed' } });
  });

  app.get('/api/health', async () => ({ ok: true }));
  await app.register(authRoutes, { prefix: '/api/auth' });
  await app.register(orderRoutes, { prefix: '/api/orders', lookup });
  await app.register(flipkartRoutes, { prefix: '/api/orders' });
  await app.register(recordingRoutes, { prefix: '/api/recordings', r2: r2 || createR2() });

  await app.register(archiveRoutes, { prefix: '/api/archive' });
  await app.register(userRoutes, { prefix: '/api/users' });

  // Serve the web app (parent folder) when it is deployed together with the API.
  const webRoot = fileURLToPath(new URL('../../', import.meta.url));
  if (existsSync(webRoot + 'index.html') && process.env.SERVE_WEB !== 'false') {
    await app.register(fstatic, { root: webRoot, wildcard: false, index: ['index.html'], allowedPath: p => !/^\/(backend|archive-worker|server\.js)(\/|$)|(^|\/)\.env/.test(p) });
  }

  app.setErrorHandler((err, req, reply) => {
    if (err.validation) return reply.code(400).send({ error: { code: 'VALIDATION_ERROR', message: err.message } });
    req.log.error(err);
    reply.code(err.statusCode || 500).send({ error: { code: 'INTERNAL_ERROR', message: err.statusCode && err.statusCode < 500 ? err.message : 'Something went wrong' } });
  });
  return app;
}
