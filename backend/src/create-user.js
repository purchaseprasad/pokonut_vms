// Usage: node src/create-user.js <username> "<Full Name>" <role> <warehouse>
// The password is typed at the prompt, never passed on the command line.
import bcrypt from 'bcryptjs';
import readline from 'node:readline';
import { config } from './config.js';
import { migrate, getPool, query } from './db.js';

const [username, name, role = 'packer', warehouse = 'BANGALORE'] = process.argv.slice(2);
if (!username || !name) { console.error('Usage: node src/create-user.js <username> "<Full Name>" <packer|admin|viewer> <BANGALORE|PINJORE>'); process.exit(1); }
if (!['packer', 'admin', 'viewer'].includes(role)) { console.error('role must be packer, admin or viewer'); process.exit(1); }
if (!config.databaseUrl) { console.error('DATABASE_URL is not set'); process.exit(1); }

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
rl._writeToOutput = s => { if (s.includes('Password')) process.stdout.write(s); }; // hide typing
rl.question('Password (min 8 chars): ', async pw => {
  rl.close(); console.log();
  if (pw.length < 8) { console.error('Password too short'); process.exit(1); }
  await migrate();
  await query(
    `INSERT INTO users (username, name, role, warehouse, password_hash) VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (username) DO UPDATE SET name=$2, role=$3, warehouse=$4, password_hash=$5, active=TRUE`,
    [username.toLowerCase(), name, role, warehouse.toUpperCase(), await bcrypt.hash(pw, 10)]);
  console.log(`User "${username.toLowerCase()}" saved (${role}, ${warehouse.toUpperCase()}).`);
  await getPool().end();
});
