import { config, assertConfig, missingOptional } from './config.js';
import { migrate } from './db.js';
import { buildApp } from './app.js';
import { seedAdmin } from './seed-admin.js';
import { startOmsSync } from './oms-sync.js';

assertConfig();
const off = missingOptional();
if (off.length) console.warn('WARNING: these settings are empty, so order lookup and/or video upload will not work yet: ' + off.join(', '));
await migrate();
const adminResult = await seedAdmin();
console.log(adminResult === 'skipped' ? 'Admin account: not configured (set ADMIN_PASSWORD, or run npm run create-user).' : `Admin account "${config.admin.username}": ${adminResult}.`);
const app = await buildApp();
await app.listen({ port: config.port, host: '0.0.0.0' });
startOmsSync();       // tells the OMS about finished recordings (only when the OMS is configured)
