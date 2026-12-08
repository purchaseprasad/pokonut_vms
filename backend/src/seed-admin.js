import bcrypt from 'bcryptjs';
import { query } from './db.js';
import { config } from './config.js';

// Creates the admin account from ADMIN_USERNAME / ADMIN_PASSWORD, or updates it so the
// password always matches the setting. Only a hash is stored; the password is never logged.
// Returns 'created' | 'updated' | 'unchanged' | 'skipped'.
export async function seedAdmin(admin = config.admin, log = console) {
  if (!admin.password) return 'skipped';                       // not configured: use "npm run create-user" instead
  if (admin.password.length < 8) { log.warn('ADMIN_PASSWORD is shorter than 8 characters, so the admin account was NOT created.'); return 'skipped'; }
  if (!/^[a-z0-9._-]{2,40}$/.test(admin.username)) { log.warn('ADMIN_USERNAME may only use letters, numbers, dot, dash and underscore.'); return 'skipped'; }

  const existing = (await query('SELECT id, password_hash, role, active FROM users WHERE username = $1', [admin.username])).rows[0];
  if (existing) {
    const same = await bcrypt.compare(admin.password, existing.password_hash);
    if (same && existing.role === 'admin' && existing.active) return 'unchanged';
    await query('UPDATE users SET password_hash = $2, role = $3, active = TRUE, name = $4, warehouse = $5 WHERE id = $1',
      [existing.id, await bcrypt.hash(admin.password, 10), 'admin', admin.name, admin.warehouse]);
    return 'updated';
  }
  await query('INSERT INTO users (username, name, role, warehouse, password_hash) VALUES ($1,$2,$3,$4,$5)',
    [admin.username, admin.name, 'admin', admin.warehouse, await bcrypt.hash(admin.password, 10)]);
  return 'created';
}
