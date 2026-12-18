/* Talks to the POKONUT VMS backend. Same origin by default; set VMS_CONFIG.api.baseUrl
   when the web app and the API are on different hosts (e.g. Netlify + Render). */
const Api = (() => {
  const KEY = 'pokonut_vms_session';
  const token = () => { try { return JSON.parse(localStorage.getItem(KEY)).token; } catch (e) { return null; } };

  class ApiError extends Error {
    constructor(message, status, code, extra) { super(message); this.status = status; this.code = code; this.extra = extra || {}; }
  }

  const base = (VMS_CONFIG.api && VMS_CONFIG.api.baseUrl) || '';

  // A sleeping server (free hosting) can take about a minute to wake. Wait that long for it when it has not
  // answered lately, and say so on screen instead of failing. Requests are not sent twice.
  let lastAnswer = 0, slow = 0, notice = null;
  const awake = () => Date.now() - lastAnswer < 10 * 60000;
  function showWaiting(on) {
    slow += on ? 1 : -1;
    if (slow > 0 && !notice) {
      notice = document.createElement('div'); notice.className = 'server-wait'; notice.setAttribute('role', 'status');
      notice.textContent = 'Server is starting, please wait...';
      document.body.appendChild(notice);
    } else if (slow === 0 && notice) { notice.remove(); notice = null; }
  }
  // Start waking it as soon as any page opens.
  fetch(base + '/api/health').then(r => { if (r.ok) lastAnswer = Date.now(); }).catch(() => {});

  async function request(method, path, body) {
    let res, shown = false;
    const timer = setTimeout(() => { shown = true; showWaiting(true); }, 5000);
    try {
      res = await fetch(base + '/api' + path, {
        method,
        headers: Object.assign(body === undefined ? {} : { 'Content-Type': 'application/json' }, token() ? { Authorization: 'Bearer ' + token() } : {}),
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(awake() ? 20000 : 75000)
      });
    } catch (e) {
      throw new ApiError('Cannot reach the server. Check Wi-Fi and try again.', 0, 'NETWORK');
    } finally {
      clearTimeout(timer); if (shown) showWaiting(false);
    }
    lastAnswer = Date.now();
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
