import { createHmac, timingSafeEqual } from 'node:crypto';
// Same signing as the backend (backend/src/archive-token.js). Keep both in sync.
export const signArchiveToken = (secret, id, exp) => createHmac('sha256', secret).update(`${id}.${exp}`).digest('hex');
export function verifyArchiveToken(secret, id, exp, sig) {
  if (!secret || !sig || !(Number(exp) > Date.now() / 1000)) return false;
  const want = Buffer.from(signArchiveToken(secret, id, exp)), got = Buffer.from(String(sig));
  return want.length === got.length && timingSafeEqual(want, got);
}
