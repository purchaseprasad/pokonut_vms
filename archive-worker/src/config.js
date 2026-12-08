import { fileURLToPath } from 'node:url';
import path from 'node:path';

// Load .env from this folder (works no matter where the scheduler starts the script).
try { process.loadEnvFile(fileURLToPath(new URL('../.env', import.meta.url))); } catch { /* use real environment */ }
const env = process.env;

export const config = {
  backendUrl: (env.BACKEND_URL || '').replace(/\/$/, ''),
  archiveKey: env.ARCHIVE_API_KEY || '',
  r2: { accountId: env.R2_ACCOUNT_ID || '', accessKeyId: env.R2_ACCESS_KEY_ID || '', secretAccessKey: env.R2_SECRET_ACCESS_KEY || '', bucket: env.R2_BUCKET || '' },
  root: env.ARCHIVE_ROOT ? path.resolve(env.ARCHIVE_ROOT) : '',
  minFreeBytes: Number(env.MIN_FREE_GB || 20) * 1024 ** 3,
  playPort: Number(env.PLAY_PORT || 8787),
  playSecret: env.ARCHIVE_PLAY_SECRET || '',
  maxPerRun: Number(env.MAX_PER_RUN || 1000)
};

export function requireConfig(names) {
  const map = { BACKEND_URL: config.backendUrl, ARCHIVE_API_KEY: config.archiveKey, ARCHIVE_ROOT: config.root,
    R2_ACCOUNT_ID: config.r2.accountId, R2_ACCESS_KEY_ID: config.r2.accessKeyId, R2_SECRET_ACCESS_KEY: config.r2.secretAccessKey, R2_BUCKET: config.r2.bucket,
    ARCHIVE_PLAY_SECRET: config.playSecret };
  const missing = names.filter(n => !map[n]);
  if (missing.length) throw new Error('Missing settings in .env: ' + missing.join(', '));
}
