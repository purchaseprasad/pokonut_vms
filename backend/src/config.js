// Loads .env (if present) into process.env. Values are never printed.
try { process.loadEnvFile(); } catch { /* no .env file: use real environment (Render) */ }

const env = process.env;

export const config = {
  port: Number(env.PORT || 8080),
  databaseUrl: env.DATABASE_URL || '',
  jwtSecret: env.JWT_SECRET || '',
  corsOrigin: env.CORS_ORIGIN || '*',
  orderCacheMinutes: Number(env.ORDER_CACHE_MINUTES || 60),
  // Our own OMS (Supabase Edge Functions "order-lookup" and "order-recording"). Every order comes from here.
  oms: {
    url: (env.OMS_LOOKUP_URL || '').trim(),
    key: env.OMS_KEY || '',
    // Where we tell the OMS that an order has been recorded. Defaults to the lookup address with "order-recording" instead.
    recordingUrl: ((env.OMS_RECORDING_URL || '').trim()) || (env.OMS_LOOKUP_URL || '').trim().replace(/order-lookup\/?$/, 'order-recording')
  },
  // This site's public address (used for the video link sent to the OMS), e.g. https://pokonut-vms.onrender.com
  publicUrl: (env.VMS_PUBLIC_URL || '').trim().replace(/\/$/, ''),
  // Optional: an admin account kept in sync with these settings at every start.
  admin: {
    username: (env.ADMIN_USERNAME || 'admin').trim().toLowerCase(),
    password: env.ADMIN_PASSWORD || '',
    name: env.ADMIN_NAME || 'Administrator',
    warehouse: (env.ADMIN_WAREHOUSE || 'BANGALORE').toUpperCase()
  },
  archiveKey: env.ARCHIVE_API_KEY || '',
  archive: {
    afterHours: Number(env.ARCHIVE_AFTER_HOURS || 24),
    retentionDays: Number(env.ARCHIVE_RETENTION_DAYS || 60),
    playBaseUrl: (env.ARCHIVE_PLAY_BASE_URL || '').replace(/\/$/, ''),
    playSecret: env.ARCHIVE_PLAY_SECRET || ''
  },
  r2: {
    accountId: env.R2_ACCOUNT_ID || '',
    accessKeyId: env.R2_ACCESS_KEY_ID || '',
    secretAccessKey: env.R2_SECRET_ACCESS_KEY || '',
    bucket: env.R2_BUCKET || ''
  },
  maxRecordingMin: Number(env.MAX_RECORDING_MIN || 20)
};

export const omsConfigured = () => !!(config.oms.url && config.oms.key);
export const r2Configured = () => !!(config.r2.accountId && config.r2.accessKeyId && config.r2.secretAccessKey && config.r2.bucket);

// The server cannot run at all without these two.
export function assertConfig() {
  const missing = [];
  if (!config.databaseUrl) missing.push('DATABASE_URL');
  if (!config.jwtSecret || config.jwtSecret.length < 24) missing.push('JWT_SECRET (min 24 chars)');
  if (missing.length) throw new Error('Missing environment variables: ' + missing.join(', '));
}

// These only switch features off: order lookup from the OMS, and video upload/playback.
export function missingOptional() {
  const out = [];
  if (!config.oms.url) out.push('OMS_LOOKUP_URL');
  if (!config.oms.key) out.push('OMS_KEY');
  if (!config.r2.accountId) out.push('R2_ACCOUNT_ID');
  if (!config.r2.accessKeyId) out.push('R2_ACCESS_KEY_ID');
  if (!config.r2.secretAccessKey) out.push('R2_SECRET_ACCESS_KEY');
  if (!config.r2.bucket) out.push('R2_BUCKET');
  return out;
}
