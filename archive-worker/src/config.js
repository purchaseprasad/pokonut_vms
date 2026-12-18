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
  maxPerRun: Number(env.MAX_PER_RUN || 1000),
  // Station cameras (Hikvision NVR). Only used by `npm run clips`.
  nvr: {
    host: env.NVR_HOST || '',
    port: Number(env.NVR_RTSP_PORT || 554),
    user: env.NVR_USER || '',
    password: env.NVR_PASSWORD || '',
    channels: Object.fromEntries(String(env.NVR_CHANNELS || '').split(',').map(s => s.trim().split(':').map(x => x.trim())).filter(p => p.length === 2 && p[0] && p[1]).map(([st, ch]) => [st.toUpperCase(), Number(ch)])),
    timeMode: (env.NVR_TIME_MODE || 'utc').toLowerCase(),        // 'utc', or 'local' for NVRs that read the URL time as their own clock
    utcOffsetMin: Number(env.NVR_UTC_OFFSET_MIN || 330),         // used with 'local' (India = 330)
    stream: Number(env.NVR_STREAM || 1),                         // 1 = main stream, 2 = sub stream
    transcode: env.NVR_TRANSCODE === '1',                        // convert H.265 to H.264 so every browser can play it
    ffmpeg: env.FFMPEG_PATH || 'ffmpeg',
    preSec: Number(env.CLIP_PRE_SEC || 5),
    postSec: Number(env.CLIP_POST_SEC || 10),
    parallel: Math.max(1, Number(env.CLIP_PARALLEL || 2))
  }
};

export function requireConfig(names) {
  const map = { BACKEND_URL: config.backendUrl, ARCHIVE_API_KEY: config.archiveKey, ARCHIVE_ROOT: config.root,
    R2_ACCOUNT_ID: config.r2.accountId, R2_ACCESS_KEY_ID: config.r2.accessKeyId, R2_SECRET_ACCESS_KEY: config.r2.secretAccessKey, R2_BUCKET: config.r2.bucket,
    ARCHIVE_PLAY_SECRET: config.playSecret };
  const missing = names.filter(n => !map[n]);
  if (missing.length) throw new Error('Missing settings in .env: ' + missing.join(', '));
}
