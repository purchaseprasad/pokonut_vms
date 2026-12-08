import Fastify from 'fastify';
import cors from '@fastify/cors';
import jwt from '@fastify/jwt';
import fstatic from '@fastify/static';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import { config } from './config.js';
import authRoutes from './routes/auth.js';
import orderRoutes from './routes/orders.js';
import recordingRoutes from './routes/recordings.js';
import archiveRoutes from './routes/archive.js';
import { createR2 } from './r2.js';

export async function buildApp({ lookup, r2, logger = true } = {}) {
  const app = Fastify({ logger, trustProxy: true });
  await app.register(cors, { origin: config.corsOrigin === '*' ? true : config.corsOrigin.split(','), methods: ['GET', 'POST', 'PATCH', 'OPTIONS'] });
  await app.register(jwt, { secret: config.jwtSecret, sign: { expiresIn: '12h' } });

  app.decorate('authenticate', async (req, reply) => {
    try { await req.jwtVerify(); } catch { reply.code(401).send({ error: { code: 'UNAUTHORIZED', message: 'Please log in again' } }); }
  });
  app.decorate('requireRole', (...roles) => async (req, reply) => {
    if (!roles.includes(req.user.role)) reply.code(403).send({ error: { code: 'FORBIDDEN', message: 'Not allowed' } });
  });

  app.get('/api/health', async () => ({ ok: true }));
  await app.register(authRoutes, { prefix: '/api/auth' });
  await app.register(orderRoutes, { prefix: '/api/orders', lookup });
  await app.register(recordingRoutes, { prefix: '/api/recordings', r2: r2 || createR2() });

  await app.register(archiveRoutes, { prefix: '/api/archive' });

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
