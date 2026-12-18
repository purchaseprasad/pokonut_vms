import { config } from './config.js';

async function call(method, p, body) {
  let res;
  try {
    res = await fetch(config.backendUrl + '/api/archive' + p, {
      method, headers: { 'x-archive-key': config.archiveKey, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(30000)
    });
  } catch (e) { throw new Error('cannot reach backend: ' + e.message); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { const e = new Error(data.error?.message || 'backend error ' + res.status); e.code = data.error?.code; e.status = res.status; throw e; }
  return data;
}

export const api = {
  pending: (limit, olderThanHours) => call('GET', '/pending?limit=' + limit + (olderThanHours === undefined ? '' : '&older_than_hours=' + olderThanHours)),
  cleanup: () => call('GET', '/r2-cleanup'),
  expired: () => call('GET', '/expired'),
  one: id => call('GET', '/' + id),
  clipsPending: limit => call('GET', '/clips-pending?limit=' + limit),
  clipSaved: (id, b) => call('POST', `/${id}/clip-saved`, b),
  clipFailed: (id, error) => call('POST', `/${id}/clip-failed`, { error }),
  archived: (id, b) => call('POST', `/${id}/archived`, b),
  r2Deleted: id => call('POST', `/${id}/r2-deleted`, {}),
  expire: id => call('POST', `/${id}/expired`, {})
};
