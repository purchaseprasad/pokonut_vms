/* My Work: a packer's own numbers (parcels by channel, average pack time). */
(() => {
  const $ = UI.$;
  const session = Auth.require();
  UI.header('mywork.html');

  const dur = s => s ? UI.fmtDuration(s) : '-';

  function bars(el, entries, cls) {
    const max = Math.max(1, ...entries.map(e => e.value));
    el.innerHTML = entries.length
      ? entries.map(e => `<div class="bar"><span class="bl">${e.label}</span><div class="bt"><i class="${cls}" style="width:${Math.max(3, e.value / max * 100)}%"></i></div><b>${e.value}</b></div>`).join('')
      : '<div class="empty">Nothing packed in this period yet.</div>';
  }

  function draw(s) {
    $('#loadMsg').hidden = true;
    const label = { 1: 'Packed today', 7: 'Packed, last 7 days', 30: 'Packed, last 30 days' }[s.days] || 'Packed';
    $('#kToday').textContent = s.today;
    $('#kTotalLabel').textContent = label;
    $('#kTotal').textContent = s.total;
    $('#kAvg').textContent = dur(s.avg_duration_sec);
    $('#kFast').textContent = dur(s.fastest_sec);
    $('#kItems').textContent = s.items_packed;

    // compare with the team average (only when both are known)
    const box = $('#vsTeam');
    if (s.avg_duration_sec && s.team_avg_duration_sec) {
      const diff = s.avg_duration_sec - s.team_avg_duration_sec;
      const pct = Math.round(Math.abs(diff) / s.team_avg_duration_sec * 100);
      box.hidden = false;
      box.className = 'card ' + (diff <= 0 ? 'alert-green' : 'alert-orange');
      box.innerHTML = `Team average is <b>${dur(s.team_avg_duration_sec)}</b>. ` +
        (pct < 3 ? 'You are right on the team average.' : diff < 0 ? `You are <b>${pct}% faster</b> than the team.` : `You are <b>${pct}% slower</b> than the team.`);
    } else box.hidden = true;

    bars($('#byChannel'), s.by_channel.map(c => ({ label: `${UI.esc(c.channel)}<br><span class="muted small">avg ${dur(c.avg_duration_sec)}</span>`, value: c.count })), 'g');
    bars($('#byDay'), s.by_day.map(d => ({ label: UI.esc(d.day), value: d.count })), 'b');
  }

  async function load() {
    $('#loadMsg').hidden = false; $('#loadMsg').textContent = 'Loading...';
    try { draw(await Api.get('/recordings/my-stats?days=' + $('#days').value)); }
    catch (e) { $('#loadMsg').hidden = false; $('#loadMsg').innerHTML = `<span class="red">${UI.esc(e.message)}</span>`; }
  }
  $('#days').onchange = load;
  load();
})();
