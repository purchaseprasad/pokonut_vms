/* Employee session. Login is checked by the backend; the token is kept on this phone. */
const Auth = (() => {
  const KEY = 'pokonut_vms_session';

  const current = () => { try { return JSON.parse(localStorage.getItem(KEY)); } catch (e) { return null; } };

  async function login({ username, password, station }) {
    username = String(username || '').trim();
    if (!username || !password) throw new Error('Enter your username and password.');
    const { token, user } = await Api.post('/auth/login', { username, password });
    const s = {
      token, userId: user.id, employeeId: user.username.toUpperCase(), name: user.name,
      warehouse: user.warehouse, station: station || '', role: user.role, loginAt: new Date().toISOString()
    };
    localStorage.setItem(KEY, JSON.stringify(s));
    return s;
  }

  const logout = () => { localStorage.removeItem(KEY); location.href = 'login.html'; };

  // Call at top of every protected page.
  function require(role) {
    const s = current();
    if (!s || !s.token) { localStorage.removeItem(KEY); location.replace('login.html'); throw new Error('redirect'); }
    // 'admin' = admins only; 'staff' = admins and viewers (read-only)
    if (role === 'admin' && s.role !== 'admin') { alert('Admin access only.'); location.replace('index.html'); throw new Error('redirect'); }
    if (role === 'staff' && s.role !== 'admin' && s.role !== 'viewer') { alert('Not allowed.'); location.replace('index.html'); throw new Error('redirect'); }
    return s;
  }

  // ----- login page wiring -----
  function initLoginPage() {
    const f = document.getElementById('loginForm');
    if (!f) return;
    const st = document.getElementById('station');
    VMS_CONFIG.stations.forEach(s => st.add(new Option(s, s)));
    const prev = current();
    if (prev) { f.username.value = (prev.employeeId || '').toLowerCase(); st.value = prev.station; }
    f.onsubmit = async e => {
      e.preventDefault();
      const err = document.getElementById('loginErr'), btn = f.querySelector('button[type=submit]');
      err.textContent = ''; btn.disabled = true;
      try {
        const s = await login({ username: f.username.value, password: f.password.value, station: st.value });
        location.href = s.role === 'admin' ? 'dashboard.html' : s.role === 'viewer' ? 'recordings.html' : 'packing.html';
      } catch (ex) { err.textContent = ex.message; btn.disabled = false; }
    };
  }
  document.addEventListener('DOMContentLoaded', initLoginPage);

  return { current, login, logout, require };
})();
