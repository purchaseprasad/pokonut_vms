/* Accounts (admin only): create packers / viewers / admins, change role or warehouse, reset password, disable. */
(() => {
  const $ = UI.$;
  const session = Auth.require('admin');
  UI.header('accounts.html');

  const ROLE_LABEL = { packer: 'Packer', viewer: 'Viewer', admin: 'Admin' };
  const ROLE_HELP = { packer: 'Scans and records packing videos.', viewer: 'Finds and plays videos, sees the dashboard. Cannot record or export.', admin: 'Everything, including accounts and CSV export.' };
  let users = [];

  const randomPassword = () => {
    const chars = 'ABCDEFGHJKMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
    const a = new Uint32Array(10); crypto.getRandomValues(a);
    return Array.from(a, n => chars[n % chars.length]).join('');
  };

  async function load() {
    try { users = (await Api.get('/users')).users; }
    catch (e) { $('#loadMsg').textContent = e.message; return; }
    $('#loadMsg').hidden = true; $('#listCard').hidden = false;
    draw();
  }

  function draw() {
    $('#list').innerHTML = users.map(u => `<div class="recrow" data-id="${u.id}">
      <div class="row-between">
        <div><b>${UI.esc(u.name)}</b> ${u.id === session.userId ? '<span class="muted small">(you)</span>' : ''}<br>
          <span class="muted small">${UI.esc(u.username)} &middot; ${ROLE_LABEL[u.role] || u.role} &middot; ${UI.esc(u.warehouse)}</span></div>
        <span class="chip ${u.active ? 'green' : 'grey'}">${u.active ? 'Active' : 'Disabled'}</span>
      </div>
      <div class="btn-row">
        <button class="btn btn-grey small-btn" data-act="edit">Edit</button>
        <button class="btn btn-grey small-btn" data-act="pw">Reset password</button>
        ${u.id === session.userId ? '' : `<button class="btn ${u.active ? 'btn-red' : 'btn-green'} small-btn" data-act="toggle">${u.active ? 'Disable' : 'Enable'}</button>`}
      </div></div>`).join('') || '<div class="empty">No accounts yet.</div>';
  }

  const roleOptions = sel => ['packer', 'viewer', 'admin'].map(r => `<option value="${r}" ${r === sel ? 'selected' : ''}>${ROLE_LABEL[r]}</option>`).join('');
  const whOptions = sel => ['BANGALORE', 'PINJORE'].map(w => `<option ${w === sel ? 'selected' : ''}>${w}</option>`).join('');

  function createDialog() {
    const m = UI.modal({
      title: 'Create account',
      html: `<label>Full name<input id="cName" autocomplete="off" maxlength="80"></label>
        <label>Username (login)<input id="cUser" autocomplete="off" autocapitalize="none" maxlength="40" placeholder="e.g. ravi"></label>
        <label>Role<select id="cRole">${roleOptions('packer')}</select></label>
        <div class="muted small" id="cHelp">${ROLE_HELP.packer}</div>
        <label>Warehouse<select id="cWh">${whOptions('BANGALORE')}</select></label>
        <label>Password (min 8 characters)<input id="cPw" autocomplete="new-password" maxlength="100"></label>
        <button type="button" class="btn btn-grey small-btn" id="cGen" style="margin-top:6px">Generate password</button>
        <div class="muted small" id="cErr" style="color:#b91c1c"></div>`,
      buttons: [{ label: 'Cancel', cls: 'btn-grey' }, {
        label: 'Create', cls: 'btn-green',
        onClick: async w => {
          const q = s => $(s, w), err = q('#cErr'); err.textContent = '';
          const body = { name: q('#cName').value.trim(), username: q('#cUser').value.trim().toLowerCase(), role: q('#cRole').value, warehouse: q('#cWh').value, password: q('#cPw').value };
          if (!body.name || !body.username) { err.textContent = 'Enter the name and username.'; return false; }
          if (body.password.length < 8) { err.textContent = 'Password must be at least 8 characters.'; return false; }
          try { await Api.post('/users', body); }
          catch (e) { err.textContent = e.message; return false; }
          UI.toast('Account created', 'green');
          UI.modal({ title: 'Share these login details', html: `<p>Give this to <b>${UI.esc(body.name)}</b>. The password is not shown again.</p>
            <p>Username: <b>${UI.esc(body.username)}</b><br>Password: <b>${UI.esc(body.password)}</b><br>Role: ${ROLE_LABEL[body.role]} &middot; ${body.warehouse}</p>` });
          load();
        }
      }]
    });
    $('#cRole', m.el).onchange = e => { $('#cHelp', m.el).textContent = ROLE_HELP[e.target.value]; };
    $('#cGen', m.el).onclick = () => { $('#cPw', m.el).value = randomPassword(); };
  }

  function editDialog(u) {
    UI.modal({
      title: 'Edit ' + u.username,
      html: `<label>Full name<input id="eName" value="${UI.esc(u.name)}" maxlength="80"></label>
        <label>Role<select id="eRole" ${u.id === session.userId ? 'disabled' : ''}>${roleOptions(u.role)}</select></label>
        <label>Warehouse<select id="eWh">${whOptions(u.warehouse)}</select></label>
        <div class="muted small" id="eErr" style="color:#b91c1c"></div>`,
      buttons: [{ label: 'Cancel', cls: 'btn-grey' }, {
        label: 'Save', cls: 'btn-green',
        onClick: async w => {
          const err = $('#eErr', w); err.textContent = '';
          const body = { name: $('#eName', w).value.trim(), warehouse: $('#eWh', w).value };
          if (u.id !== session.userId) body.role = $('#eRole', w).value;
          if (!body.name) { err.textContent = 'Enter a name.'; return false; }
          try { await Api.patch('/users/' + u.id, body); } catch (e) { err.textContent = e.message; return false; }
          UI.toast('Saved', 'green'); load();
        }
      }]
    });
  }

  function passwordDialog(u) {
    UI.modal({
      title: 'Reset password for ' + u.username,
      html: `<label>New password (min 8 characters)<input id="pPw" autocomplete="new-password" maxlength="100"></label>
        <button type="button" class="btn btn-grey small-btn" id="pGen" style="margin-top:6px">Generate password</button>
        <div class="muted small" id="pErr" style="color:#b91c1c"></div>`,
      buttons: [{ label: 'Cancel', cls: 'btn-grey' }, {
        label: 'Set password', cls: 'btn-orange',
        onClick: async w => {
          const err = $('#pErr', w); err.textContent = '';
          const pw = $('#pPw', w).value;
          if (pw.length < 8) { err.textContent = 'Password must be at least 8 characters.'; return false; }
          try { await Api.patch('/users/' + u.id, { password: pw }); } catch (e) { err.textContent = e.message; return false; }
          UI.modal({ title: 'Password changed', html: `<p>New password for <b>${UI.esc(u.username)}</b>: <b>${UI.esc(pw)}</b></p><p class="muted small">It is not shown again.</p>` });
        }
      }]
    }).el.querySelector('#pGen').onclick = e => { e.target.closest('.modal').querySelector('#pPw').value = randomPassword(); };
  }

  $('#newBtn').onclick = createDialog;
  $('#list').onclick = async e => {
    const b = e.target.closest('button[data-act]'); if (!b) return;
    const u = users.find(x => x.id === Number(b.closest('[data-id]').dataset.id)); if (!u) return;
    if (b.dataset.act === 'edit') editDialog(u);
    else if (b.dataset.act === 'pw') passwordDialog(u);
    else if (b.dataset.act === 'toggle') {
      const next = !u.active;
      if (!await UI.confirmBox(next ? 'Enable account' : 'Disable account', next ? `Let <b>${UI.esc(u.name)}</b> log in again?` : `<b>${UI.esc(u.name)}</b> will be logged out and cannot log in until you enable the account again. Their videos are kept.`, next ? 'Enable' : 'Disable', next ? 'btn-green' : 'btn-red')) return;
      try { await Api.patch('/users/' + u.id, { active: next }); UI.toast(next ? 'Enabled' : 'Disabled', 'green'); load(); }
      catch (er) { UI.toast(er.message, 'red'); }
    }
  };

  load();
})();
