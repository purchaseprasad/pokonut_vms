import path from 'node:path';

// Turns a stored relative path like "BANGALORE/2026/12/07/x.mp4" into an absolute path
// inside the archive root. Refuses anything that could escape the root.
export function safeJoin(root, rel) {
  if (!rel || typeof rel !== 'string') throw new Error('empty path');
  const parts = rel.split('/');
  if (parts.some(p => !/^[A-Za-z0-9._-]+$/.test(p) || p === '.' || p === '..')) throw new Error('unsafe path: ' + rel);
  const full = path.join(root, ...parts);
  if (!full.startsWith(root + path.sep)) throw new Error('path escapes archive root: ' + rel);
  return full;
}

// "videos/BANGALORE/2026/12/07/x.mp4" -> "BANGALORE/2026/12/07/x.mp4"
export const relFromKey = key => String(key).replace(/^videos\//, '');
