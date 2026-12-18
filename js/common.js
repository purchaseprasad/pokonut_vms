/* Shared UI helpers: toast, formatting, header, modal, video player. */
const UI = (() => {
  const $ = (s, r = document) => r.querySelector(s);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const pad = n => String(n).padStart(2, '0');

  const fmtDuration = sec => { sec = Math.max(0, Math.round(sec || 0)); const h = Math.floor(sec / 3600), m = Math.floor(sec % 3600 / 60), s = sec % 60; return (h ? pad(h) + ':' : '') + pad(m) + ':' + pad(s); };
  const fmtSize = b => { if (!b) return '0 KB'; const u = ['B', 'KB', 'MB', 'GB']; let i = 0; while (b >= 1024 && i < 3) { b /= 1024; i++; } return b.toFixed(i > 1 ? 1 : 0) + ' ' + u[i]; };
  const fmtDateTime = iso => { if (!iso) return '-'; const d = new Date(iso); return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()); };
  const dayKey = iso => { const d = new Date(iso); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); };

  function toast(msg, type = '', ms = 3500) {
    let box = $('#toasts'); if (!box) { box = document.createElement('div'); box.id = 'toasts'; document.body.appendChild(box); }
    const t = document.createElement('div'); t.className = 'toast ' + type; t.textContent = msg; box.appendChild(t);
    setTimeout(() => t.remove(), ms);
  }

  // ----- modal -----
  function modal({ title, html, buttons = [{ label: 'Close', cls: 'btn-grey' }], onClose }) {
    const wrap = document.createElement('div'); wrap.className = 'modal-back';
    wrap.innerHTML = `<div class="modal" role="dialog"><h3>${esc(title)}</h3><div class="modal-body">${html || ''}</div><div class="modal-actions"></div></div>`;
    const acts = $('.modal-actions', wrap);
    const close = () => { wrap.remove(); if (onClose) onClose(); };
    buttons.forEach(b => {
      const el = document.createElement('button'); el.className = 'btn ' + (b.cls || 'btn-grey'); el.textContent = b.label;
      el.onclick = async () => { if (b.onClick) { const keep = await b.onClick(wrap); if (keep === false) return; } close(); };
      acts.appendChild(el);
    });
    document.body.appendChild(wrap);
    return { el: wrap, close };
  }

  const confirmBox = (title, text, okLabel = 'Yes', okCls = 'btn-orange') => new Promise(res => {
    modal({ title, html: `<p>${text}</p>`, buttons: [{ label: 'Cancel', cls: 'btn-grey', onClick: () => res(false) }, { label: okLabel, cls: okCls, onClick: () => res(true) }], onClose: () => res(false) });
  });

  function playVideo(meta, blob) {
    const url = URL.createObjectURL(blob);
    modal({
      title: meta.orderId + '  |  AWB ' + meta.awb,
      html: `<video src="${url}" controls playsinline autoplay style="width:100%;border-radius:10px;background:#000"></video>
             <p class="muted small">${esc(meta.fileName)} &middot; ${fmtDuration(meta.durationSec)} &middot; ${fmtSize(meta.fileSize)}</p>`,
      onClose: () => URL.revokeObjectURL(url)
    });
  }

  // ----- header -----
  function header(active) {
    const s = Auth.current(); if (!s) return;
    const ICON = {
      pack: '<path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/>',
      rto: '<path d="M9 7L4 12l5 5"/><path d="M4 12h11a5 5 0 010 10h-2"/>',
      cam: '<rect x="3" y="6" width="13" height="10" rx="2"/><path d="M16 10l5-3v10l-5-3"/><path d="M9 16v4M6 20h6"/>',
      find: '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l5 5"/>',
      dash: '<path d="M5 20V10M12 20V4M19 20v-7"/>',
      me: '<path d="M4 20V11M10 20V5M16 20v-6"/><path d="M3 20h18"/><circle cx="19" cy="7" r="2.5"/>',
      ord:'<path d="M6 3h9l4 4v14H6z"/><path d="M14 3v5h5M9 12h7M9 16h7"/>',
      imp:'<path d="M12 16V4M7 9l5-5 5 5"/><path d="M4 15v4h16v-4"/>',
      acct: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.6-3.6 3.3-5.5 6.5-5.5s5.9 1.9 6.5 5.5"/><path d="M16 4.6a3.5 3.5 0 010 6.8M18.5 14.8c1.8.7 3 2.4 3.4 5.2"/>'
    };
    const links = [];
    if (s.role !== 'viewer') links.push(['packing.html', 'Pack', 'pack'], ['rto.html', 'RTO', 'rto'], ['ipcam.html', 'IP cam', 'cam']);
    if (s.role === 'packer') links.push(['mywork.html', 'My work', 'me']);
    links.push(['recordings.html', 'Find video', 'find']);
    links.push(['orders.html', 'Orders', 'ord']);
    if (s.role === 'admin' || s.role === 'viewer') links.push(['dashboard.html', 'Dashboard', 'dash']);
    if (s.role === 'admin') links.push(['import.html', 'Import', 'imp']);
    if (s.role === 'admin') links.push(['accounts.html', 'Accounts', 'acct']);
    const h = document.createElement('header'); h.className = 'topbar';
    h.innerHTML = `<a class="brand" href="index.html"><img class="logo-img" src="assets/pokonut-logo.png" alt="POKONUT" onerror="this.replaceWith(Object.assign(document.createElement('span'),{className:'logo',textContent:'P'}))"><small>VMS</small></a>
      <nav class="tabs" aria-label="Main">${links.map(l => `<a href="${l[0]}" class="${l[0] === active ? 'on' : ''}"><svg viewBox="0 0 24 24" aria-hidden="true">${ICON[l[2]]}</svg><span>${l[1]}</span></a>`).join('')}</nav>
      <div class="who"><div><b>${esc(s.name)}</b><span>${esc(s.employeeId)} &middot; ${esc(s.warehouse)}${s.station ? ' &middot; ' + esc(s.station) : ''}</span></div>
      <a href="#" id="logoutLink" class="logout">Log out</a></div>`;
    document.body.prepend(h);
    document.body.classList.add('has-tabs');
    $('#logoutLink', h).onclick = e => { e.preventDefault(); if (window.__vmsBusy && window.__vmsBusy()) { alert('A recording is active. Finish packing before logging out.'); return; } Auth.logout(); };
    // Block in-app navigation during recording
    h.addEventListener('click', e => { const a = e.target.closest('a[href]'); if (a && a.id !== 'logoutLink' && window.__vmsBusy && window.__vmsBusy()) { if (!confirm('Recording is active! Leaving this page will stop the camera. Stay on this page?\n\nOK = stay, Cancel = leave')) return; e.preventDefault(); } });
  }

  const chip = status => {
    const m = {
      recording: ['Recording', 'red'], pending: ['Waiting to upload', 'orange'], download_triggered: ['Confirm download', 'orange'],
      saved: ['Saved', 'green'], failed: ['Failed', 'red'],
      // server statuses
      stopped: ['Not uploaded', 'orange'], uploading: ['Uploading', 'orange'], in_r2: ['In cloud', 'green'],
      archived: ['Archived', 'green'], expired: ['Deleted', 'grey']
    }[status] || [status, 'grey'];
    return `<span class="chip ${m[1]}">${m[0]}</span>`;
  };

  return { $, esc, fmtDuration, fmtSize, fmtDateTime, dayKey, toast, modal, confirmBox, playVideo, header, chip };
})();
