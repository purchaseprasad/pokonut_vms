import bcrypt from 'bcryptjs';
import { query } from '../db.js';

const ROLES = ['packer', 'viewer', 'admin'];
const WAREHOUSES = ['BANGALORE', 'PINJORE'];
const USERNAME = '^[a-z0-9._-]{3,40}$';

const err = (reply, status, code, message) => reply.code(status).send({ error: { code, message } });
const pub = u => ({ id: u.id, username: u.username, name: u.name, role: u.role, warehouse: u.warehouse, active: u.active, created_at: u.created_at });

// Account management: admin only. Passwords are only ever stored as bcrypt hashes and never returned.
export default async function (app) {
  const admin = { preHandler: [app.authenticate, app.requireRole('admin')] };

  app.get('/', admin, async () => {
    const { rows } = await query(
      `SELECT id, username, name, role, warehouse, active, created_at FROM users ORDER BY active DESC, role, username`);
    return { users: rows.map(pub) };
  });

  app.post('/', {
    ...admin,
    schema: {
      body: {
        type: 'object', required: ['username', 'name', 'role', 'password'],
        properties: {
          username: { type: 'string', maxLength: 60 }, name: { type: 'string', minLength: 1, maxLength: 80 },
          role: { type: 'string', enum: ROLES }, warehouse: { type: 'string', enum: WAREHOUSES },
          password: { type: 'string', minLength: 8, maxLength: 200 }
        }
      }
    }
  }, async (req, reply) => {
    const username = req.body.username.trim().toLowerCase();
    if (!new RegExp(USERNAME).test(username)) return err(reply, 400, 'BAD_USERNAME', 'Username must be 3-40 characters: letters, numbers, dot, dash or underscore.');
    const exists = (await query('SELECT 1 FROM users WHERE username = $1', [username])).rows[0];
    if (exists) return err(reply, 409, 'USERNAME_TAKEN', 'That username already exists.');
    const hash = await bcrypt.hash(req.body.password, 10);
    const { rows } = await query(
      `INSERT INTO users (username, name, role, warehouse, password_hash) VALUES ($1,$2,$3,$4,$5)
       RETURNING id, username, name, role, warehouse, active, created_at`,
      [username, req.body.name.trim(), req.body.role, req.body.warehouse || 'BANGALORE', hash]);
    await query('INSERT INTO audit_log (user_id, action, detail) VALUES ($1,$2,$3)', [req.user.id, 'user_created', `${username} (${req.body.role})`]).catch(() => {});
    return reply.code(201).send({ user: pub(rows[0]) });
  });

  // Change name, role, warehouse, active flag or password. Send only what changes.
  app.patch('/:id', {
    ...admin,
    schema: {
      body: {
        type: 'object', minProperties: 1,
        properties: {
          name: { type: 'string', minLength: 1, maxLength: 80 }, role: { type: 'string', enum: ROLES },
          warehouse: { type: 'string', enum: WAREHOUSES }, active: { type: 'boolean' },
          password: { type: 'string', minLength: 8, maxLength: 200 }
        }
      }
    }
  }, async (req, reply) => {
    const id = Number(req.params.id);
    const target = (await query('SELECT * FROM users WHERE id = $1', [id])).rows[0];
    if (!target) return err(reply, 404, 'NOT_FOUND', 'User not found');
    const b = req.body;
    const self = id === req.user.id;
    if (self && (b.active === false || (b.role && b.role !== 'admin'))) {
      return err(reply, 409, 'CANNOT_LOCK_YOURSELF', 'You cannot disable or demote your own account.');
    }
    const losesAdmin = target.role === 'admin' && target.active && (b.active === false || (b.role && b.role !== 'admin'));
    if (losesAdmin) {
      const others = (await query(`SELECT COUNT(*)::int AS n FROM users WHERE role = 'admin' AND active = TRUE AND id <> $1`, [id])).rows[0].n;
      if (!others) return err(reply, 409, 'LAST_ADMIN', 'At least one active admin is required.');
    }
    const sets = [], vals = [];
    const add = (col, v) => { vals.push(v); sets.push(`${col} = $${vals.length}`); };
    if (b.name !== undefined) add('name', b.name.trim());
    if (b.role !== undefined) add('role', b.role);
    if (b.warehouse !== undefined) add('warehouse', b.warehouse);
    if (b.active !== undefined) add('active', b.active);
    if (b.password !== undefined) add('password_hash', await bcrypt.hash(b.password, 10));
    vals.push(id);
    const { rows } = await query(
      `UPDATE users SET ${sets.join(', ')} WHERE id = $${vals.length} RETURNING id, username, name, role, warehouse, active, created_at`, vals);
    const changed = Object.keys(b).map(k => k === 'password' ? 'password reset' : k).join(', ');
    await query('INSERT INTO audit_log (user_id, action, detail) VALUES ($1,$2,$3)', [req.user.id, 'user_updated', `${target.username}: ${changed}`]).catch(() => {});
    return { user: pub(rows[0]) };
  });
}
