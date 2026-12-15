/* Talks to the POKONUT VMS backend. Same origin by default; set VMS_CONFIG.api.baseUrl
   when the web app and the API are on different hosts (e.g. Netlify + Render). */
const Api = (() => {
  const KEY = 'pokonut_vms_session';
  const token = () => { try { return JSON.parse(localStorage.getItem(KEY)).token; } catch (e) { return null; } };

  class ApiError extends Error {
    constructor(message, status, code, extra) { super(message); this.status = status; this.code = code; this.extra = extra || {}; }
  }

  async function request(method, path, body) {
    const base = (VMS_CONFIG.api && VMS_CONFIG.api.baseUrl) || '';
    let res;
    try {
      res = await fetch(base + '/api' + path, {
        method,
        headers: Object.assign(body === undefined ? {} : { 'Content-Type': 'application/json' }, token() ? { Authorization: 'Bearer ' + token() } : {}),
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(20000)
      });
    } catch (e) {
      throw new ApiError('Cannot reach the server. Check Wi-Fi and try again.', 0, 'NETWORK');
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const er = data.error || {};
      if (res.status === 401 && path !== '/auth/login' && !(window.__vmsBusy && window.__vmsBusy())) {
        localStorage.removeItem(KEY); location.replace('login.html');
      }
      throw new ApiError(er.message || 'Request failed (' + res.status + ')', res.status, er.code || 'HTTP_' + res.status, er);
    }
    return data;
  }

  return {
    ApiError,
    get: p => request('GET', p),
    del: p => request('DELETE', p),
    post: (p, b) => request('POST', p, b === undefined ? {} : b),
    patch: (p, b) => request('PATCH', p, b)
  };
})();
