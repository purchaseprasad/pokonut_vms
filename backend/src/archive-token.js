import { createHmac, timingSafeEqual } from 'node:crypto';

// Short-lived signed link for the archive playback server on the hard-disk PC.
// The same function is used by that server to verify the link (shared secret, no network call).
export function signArchiveToken(secret, id, expiresAtSec) {
  return createHmac('sha256', secret).update(`${id}.${expiresAtSec}`).digest('hex');
}

export function verifyArchiveToken(secret, id, expiresAtSec, sig) {
  if (!secret || !sig || !(Number(expiresAtSec) > Date.now() / 1000)) return false;
  const want = Buffer.from(signArchiveToken(secret, id, expiresAtSec));
  const got = Buffer.from(String(sig));
  return want.length === got.length && timingSafeEqual(want, got);
}
