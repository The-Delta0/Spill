const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
let status = 'held';

async function api(url, body) {
  const opt = body !== undefined
    ? { method: 'POST', headers: { 'content-type': 'application/json', 'x-spill-admin': '1' }, body: JSON.stringify(body), credentials: 'same-origin' }
    : { credentials: 'same-origin' };
  const res = await fetch(url, opt);
  if (res.status === 401 && !url.endsWith('/login')) { show(false); throw new Error('logged out'); }
  return { ok: res.ok, data: await res.json().catch(() => ({})) };
}

function show(loggedIn) {
  $('#login').hidden = loggedIn;
  $('#panel').hidden = !loggedIn;
  if (loggedIn) { stats(); list(); notes(); }
}

$('#loginForm').onsubmit = async (e) => {
  e.preventDefault();
  $('#loginErr').textContent = '';
  const { ok, data } = await api('/api/admin/login', { username: $('#u').value, password: $('#p').value });
  $('#p').value = '';
  if (ok) show(true); else $('#loginErr').textContent = data.error || 'Login failed';
};
$('#logout').onclick = async () => { await api('/api/admin/logout', {}); show(false); };

async function stats() {
  const { data } = await api('/api/admin/stats');
  const s = [
    ['held', 'need review', data.held > 0], ['live', 'live'], ['today', 'posted in 24h'],
    ['rejected', 'blocked by bot'], ['subscribers', 'email subscribers'],
  ];
  $('#stats').replaceChildren(...s.map(([k, label, alert]) => {
    const d = document.createElement('div'); d.className = 'stat' + (alert ? ' alert' : '');
    const b = document.createElement('b'); b.textContent = data[k];
    const sp = document.createElement('span'); sp.textContent = label;
    d.append(b, sp); return d;
  }));
  $('#tabs [data-s="held"]').textContent = `⏳ Needs review (${data.held})`;
  $('#tabs [data-s="comments"]').textContent = `💬 Comments${data.held_comments ? ` (${data.held_comments} to review)` : ''}`;
  $('#approval').checked = data.settings.approval_mode === '1';
  $('#open').checked = data.settings.posting_open === '1';
  $('#banned').value = data.settings.extra_banned || '';
  $('#services').textContent = `AI moderation: ${data.ai ? 'ON ✅' : 'off (rules only)'} · Email: ${data.email ? 'ON ✅' : 'off (console)'}`;
}

async function list() {
  if (status === 'comments') return listComments();
  const q = $('#q').value.trim();
  const { data } = await api(`/api/admin/confessions?status=${status}&q=${encodeURIComponent(q)}`);
  const box = $('#list');
  if (!data.length) { box.innerHTML = '<p class="none">Nothing here 🎉</p>'; return; }
  box.replaceChildren(...data.map(item));
}

function item(c) {
  const el = document.createElement('div');
  el.className = 'item ' + c.category;
  const top = document.createElement('div'); top.className = 'top-line';
  const add = (txt, cls) => { const s = document.createElement('span'); s.textContent = txt; if (cls) s.className = cls; top.append(s); };
  add('#' + c.id); add(c.category); add(new Date(c.created_at).toLocaleString());
  if (c.mod_reason) add('🤖 ' + c.mod_reason, 'reason');
  if (c.reports) add(`🚩 ${c.reports} reports`, 'reports');
  if (c.pinned) add('📌 pinned');
  const total = c.r_fire + c.r_cry + c.r_skull + c.r_heart;
  if (total) add(`💬 ${total} reactions`);

  const body = document.createElement('div'); body.className = 'body'; body.textContent = c.body;
  const btns = document.createElement('div'); btns.className = 'btns';
  const btn = (label, cls, fn) => { const b = document.createElement('button'); b.textContent = label; if (cls) b.className = cls; b.onclick = fn; btns.append(b); };
  const act = (a) => async () => { await api(`/api/admin/confessions/${c.id}/${a}`, {}); stats(); list(); };

  if (c.status !== 'live') btn('✅ Approve', 'ok', act('approve'));
  if (c.status === 'live') btn('🙈 Hide', '', act('hide'));
  if (c.status === 'live') btn(c.pinned ? 'Unpin' : '📌 Pin', '', act(c.pinned ? 'unpin' : 'pin'));
  if (c.status !== 'rejected') btn('🚫 Reject', 'no', act('reject'));
  btn('✏️ Edit', '', async (e) => {
    if (body.isContentEditable) {
      await api(`/api/admin/edit/${c.id}`, { body: body.innerText });
      body.contentEditable = 'false'; e.target.textContent = '✏️ Edit';
    } else { body.contentEditable = 'true'; body.focus(); e.target.textContent = '💾 Save'; }
  });
  if (c.status === 'live') btn('💬 Comment as admin dude', '', async () => {
    const t = prompt('Your comment (shows as "the admin dude"):');
    if (t && t.trim()) { await api(`/api/admin/confessions/${c.id}/comment`, { body: t.trim() }); alert('Posted.'); }
  });
  btn('🗑 Delete forever', 'no', async () => { if (confirm(`Delete #${c.id} permanently? Its comments go too. This can’t be undone.`)) await act('delete')(); });

  el.append(top, body, btns);
  return el;
}

let cstatus = 'held';
async function listComments() {
  const box = $('#list');
  const bar = document.createElement('div'); bar.className = 'tabs';
  for (const [k, label] of [['held', 'Needs review'], ['live', 'Live'], ['rejected', 'Blocked']]) {
    const b = document.createElement('button'); b.textContent = label; if (k === cstatus) b.className = 'on';
    b.onclick = () => { cstatus = k; listComments(); }; bar.append(b);
  }
  const { data } = await api(`/api/admin/comments?status=${cstatus}`);
  const items = data.map((k) => {
    const el = document.createElement('div'); el.className = 'item';
    const top = document.createElement('div'); top.className = 'top-line';
    const who = document.createElement('span'); who.textContent = k.is_admin ? 'the admin dude' : 'anonymous'; if (k.is_admin) who.className = 'admin-c';
    const when = document.createElement('span'); when.textContent = new Date(k.created_at).toLocaleString();
    top.append(who, when);
    if (k.mod_reason && !k.is_admin) { const r = document.createElement('span'); r.className = 'reason'; r.textContent = '🤖 ' + k.mod_reason; top.append(r); }
    const body = document.createElement('div'); body.className = 'body'; body.textContent = k.body;
    const on = document.createElement('div'); on.className = 'on-post';
    on.textContent = `On #${k.cid}: “${k.confession.length > 90 ? k.confession.slice(0, 90) + '…' : k.confession}”`;
    const btns = document.createElement('div'); btns.className = 'btns';
    const b = (label, cls, a) => { const x = document.createElement('button'); x.textContent = label; if (cls) x.className = cls;
      x.onclick = async () => { if (a === 'delete' && !confirm('Delete this comment permanently?')) return; await api(`/api/admin/comments/${k.id}/${a}`, {}); stats(); listComments(); }; btns.append(x); };
    if (k.status !== 'live') b('✅ Approve', 'ok', 'approve');
    if (k.status !== 'rejected') b('🚫 Reject', 'no', 'reject');
    b('🗑 Delete', 'no', 'delete');
    el.append(top, body, on, btns); return el;
  });
  box.replaceChildren(bar, ...(items.length ? items : [Object.assign(document.createElement('p'), { className: 'none', textContent: 'Nothing here 🎉' })]));
}

async function notes() {
  const { data } = await api('/api/admin/notes');
  $('#noteList').replaceChildren(...data.map((n) => {
    const d = document.createElement('div'); d.className = 'nl';
    const p = document.createElement('p'); p.textContent = n.body;
    const del = document.createElement('button'); del.textContent = 'Delete';
    del.onclick = async () => { if (confirm('Remove this note from the wall?')) { await api(`/api/admin/notes/${n.id}/delete`, {}); notes(); } };
    d.append(p, del); return d;
  }));
}
$('#addNote').onclick = async () => {
  const body = $('#noteBody').value.trim();
  if (!body) return;
  await api('/api/admin/notes', { body });
  $('#noteBody').value = ''; notes();
};

$$('#tabs button').forEach((b) => b.onclick = () => {
  let cstatus = 'held';
async function listComments() {
  const box = $('#list');
  const bar = document.createElement('div'); bar.className = 'tabs';
  for (const [k, label] of [['held', 'Needs review'], ['live', 'Live'], ['rejected', 'Blocked']]) {
    const b = document.createElement('button'); b.textContent = label; if (k === cstatus) b.className = 'on';
    b.onclick = () => { cstatus = k; listComments(); }; bar.append(b);
  }
  const { data } = await api(`/api/admin/comments?status=${cstatus}`);
  const items = data.map((k) => {
    const el = document.createElement('div'); el.className = 'item';
    const top = document.createElement('div'); top.className = 'top-line';
    const who = document.createElement('span'); who.textContent = k.is_admin ? 'the admin dude' : 'anonymous'; if (k.is_admin) who.className = 'admin-c';
    const when = document.createElement('span'); when.textContent = new Date(k.created_at).toLocaleString();
    top.append(who, when);
    if (k.mod_reason && !k.is_admin) { const r = document.createElement('span'); r.className = 'reason'; r.textContent = '🤖 ' + k.mod_reason; top.append(r); }
    const body = document.createElement('div'); body.className = 'body'; body.textContent = k.body;
    const on = document.createElement('div'); on.className = 'on-post';
    on.textContent = `On #${k.cid}: “${k.confession.length > 90 ? k.confession.slice(0, 90) + '…' : k.confession}”`;
    const btns = document.createElement('div'); btns.className = 'btns';
    const b = (label, cls, a) => { const x = document.createElement('button'); x.textContent = label; if (cls) x.className = cls;
      x.onclick = async () => { if (a === 'delete' && !confirm('Delete this comment permanently?')) return; await api(`/api/admin/comments/${k.id}/${a}`, {}); stats(); listComments(); }; btns.append(x); };
    if (k.status !== 'live') b('✅ Approve', 'ok', 'approve');
    if (k.status !== 'rejected') b('🚫 Reject', 'no', 'reject');
    b('🗑 Delete', 'no', 'delete');
    el.append(top, body, on, btns); return el;
  });
  box.replaceChildren(bar, ...(items.length ? items : [Object.assign(document.createElement('p'), { className: 'none', textContent: 'Nothing here 🎉' })]));
}

async function notes() {
  const { data } = await api('/api/admin/notes');
  $('#noteList').replaceChildren(...data.map((n) => {
    const d = document.createElement('div'); d.className = 'nl';
    const p = document.createElement('p'); p.textContent = n.body;
    const del = document.createElement('button'); del.textContent = 'Delete';
    del.onclick = async () => { if (confirm('Remove this note from the wall?')) { await api(`/api/admin/notes/${n.id}/delete`, {}); notes(); } };
    d.append(p, del); return d;
  }));
}
$('#addNote').onclick = async () => {
  const body = $('#noteBody').value.trim();
  if (!body) return;
  await api('/api/admin/notes', { body });
  $('#noteBody').value = ''; notes();
};

$$('#tabs button').forEach((x) => x.classList.remove('on')); b.classList.add('on'); status = b.dataset.s; list();
});
let t; $('#q').oninput = () => { clearTimeout(t); t = setTimeout(list, 250); };
$('#saveSettings').onclick = async () => {
  await api('/api/admin/settings', { approval_mode: $('#approval').checked, posting_open: $('#open').checked, extra_banned: $('#banned').value });
  $('#saved').textContent = 'Saved ✓'; setTimeout(() => ($('#saved').textContent = ''), 2000);
};

fetch('/api/admin/me', { credentials: 'same-origin' }).then((r) => show(r.ok));
setInterval(() => { if (!$('#panel').hidden) stats(); }, 30000);
