import bcrypt from 'bcryptjs';
import { query } from '../db.js';

const fails = new Map(); // "ip|username" -> { n, until }
const MAX_FAILS = 5, LOCK_MS = 5 * 60 * 1000;

export default async function (app) {
  app.post('/login', {
    schema: { body: { type: 'object', required: ['username', 'password'], properties: { username: { type: 'string', maxLength: 60 }, password: { type: 'string', maxLength: 200 } } } }
  }, async (req, reply) => {
    const username = req.body.username.trim().toLowerCase();
    const key = req.ip + '|' + username;
    const f = fails.get(key);
    if (f && f.n >= MAX_FAILS && f.until > Date.now()) {
      return reply.code(429).send({ error: { code: 'TOO_MANY_ATTEMPTS', message: 'Too many wrong attempts. Try again in a few minutes.' } });
    }
    const { rows } = await query('SELECT * FROM users WHERE username = $1 AND active = TRUE', [username]);
    const u = rows[0];
    // Always run a compare so response time doesn't reveal whether the user exists.
    const ok = await bcrypt.compare(req.body.password, u ? u.password_hash : '$2a$10$invalidinvalidinvalidinvalidinvalidinvalidinvalidinvalidi');
    if (!u || !ok) {
      fails.set(key, { n: (f && f.until > Date.now() ? f.n : 0) + 1, until: Date.now() + LOCK_MS });
      return reply.code(401).send({ error: { code: 'INVALID_LOGIN', message: 'Wrong username or password' } });
    }
    fails.delete(key);
    const user = { id: u.id, username: u.username, name: u.name, role: u.role, warehouse: u.warehouse };
    await query('INSERT INTO audit_log (user_id, action) VALUES ($1, $2)', [u.id, 'login']);
    return { token: app.jwt.sign(user), user };
  });

  app.get('/me', { preHandler: app.authenticate }, async req => ({ user: req.user }));
}
