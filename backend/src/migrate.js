import { config } from './config.js';
import { migrate, getPool } from './db.js';
if (!config.databaseUrl) throw new Error('DATABASE_URL is not set');
await migrate();
console.log('Database schema is up to date.');
await getPool().end();
