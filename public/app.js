// spill. front-end — no trackers, no analytics, no cookies.
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const LABEL = { confession: 'Confession', crush: 'Crush', tea: 'Tea', rant: 'Rant', shoutout: 'Shoutout' };
const MAX_WORDS = 1000;
const words = (t) => (t.match(/\S+/g) || []).length;
const EMOJI = { fire: '🔥', cry: '😭', skull: '💀', heart: '❤️' };

const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
};
let reacted = store.get('spill_reacted', {});
let state = { cat: '', sort: 'new', oldest: null, latest: '' };
let isAdmin = false;
let category = 'confession';

// A random key that lives only in this browser. The server mixes it with each
// post's code, so you're recognisable as "OP" in your own thread but can't be
// followed from post to post.
const myKey = (() => {
  try {
    let k = localStorage.getItem('spill_key');
    if (!k || !/^[A-Za-z0-9_-]{20,64}$/.test(k)) {
      const b = new Uint8Array(24); crypto.getRandomValues(b);
      k = btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
      localStorage.setItem('spill_key', k);
    }
    return k;
  } catch { return ''; }
})();

function ago(ts) {
  const m = Math.round((Date.now() - ts) / 6e4);
  if (m < 10) return 'just now';
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.round(h / 24);
  return d < 7 ? `${d}d ago` : new Date(ts).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

function card(c) {
  const el = document.createElement('article');
  el.className = `note ${c.category}${c.pinned ? ' pinned' : ''}`;
  el.id = 'c' + c.id;

  const meta = document.createElement('div');
  meta.className = 'meta';
  const cl = document.createElement('span'); cl.className = 'cat-l'; cl.textContent = LABEL[c.category] || c.category;
  const time = document.createElement('span'); time.className = 'time'; time.textContent = ago(c.created_at);
  meta.append(cl);
  if (c.pinned) { const pin = document.createElement('span'); pin.className = 'pin-l'; pin.textContent = 'Pinned'; meta.append(pin); }
  if (c.mine) { const me = document.createElement('span'); me.className = 'mine-l'; me.textContent = 'Your post'; meta.append(me); }
  meta.append(time);

  const p = document.createElement('p');
  p.className = 'text' + (c.body.length > 220 ? ' long' : '');
  p.textContent = c.body; // textContent = no HTML injection possible
  let readMore = null;
  if (c.body.length > 700) {
    p.classList.add('clamped');
    readMore = document.createElement('button');
    readMore.type = 'button'; readMore.className = 'readmore'; readMore.textContent = 'Read more';
    readMore.onclick = () => { const open = p.classList.toggle('clamped'); readMore.textContent = open ? 'Read more' : 'Show less'; };
  }

  const acts = document.createElement('div');
  acts.className = 'acts';
  for (const [k, e] of Object.entries(EMOJI)) {
    const b = document.createElement('button');
    const mine = reacted[c.id]?.includes(k);
    b.className = 're' + (mine ? ' on' : '');
    b.type = 'button';
    b.setAttribute('aria-label', k);
    b.dataset.n = c.reactions[k];
    b.textContent = `${e} ${c.reactions[k] || ''}`.trim();
    b.onclick = () => react(c.id, k, b, e);
    acts.append(b);
  }
  const cbtn = document.createElement('button');
  cbtn.className = 're cbtn'; cbtn.type = 'button';
  const setCount = (n) => { c.comments = n; cbtn.textContent = n ? `💬 ${n}` : '💬 Comment'; };
  setCount(c.comments || 0);
  acts.append(cbtn);
  const more = document.createElement('button');
  more.className = 'more-btn'; more.type = 'button'; more.textContent = '⋯'; more.setAttribute('aria-label', 'More');
  more.onclick = (ev) => { ev.stopPropagation(); openMenu(el, c.id); };
  acts.append(more);

  const thread = document.createElement('div');
  thread.className = 'thread'; thread.hidden = true;
  cbtn.onclick = () => {
    thread.hidden = !thread.hidden;
    cbtn.classList.toggle('on', !thread.hidden);
    if (!thread.hidden && !thread.dataset.loaded) openThread(c, thread, setCount);
  };

  el.append(meta, p);
  if (readMore) el.append(readMore);
  el.append(acts, thread);
  return el;
}

function commentEl(k) {
  const d = document.createElement('div');
  d.className = 'cmt' + (k.admin ? ' admin' : k.op ? ' op' : '');
  const who = document.createElement('div'); who.className = 'cmt-who';
  const name = document.createElement('span');
  if (k.admin) { name.className = 'admin-badge'; name.textContent = 'the admin dude'; }
  else if (k.op) { name.className = 'op-badge'; name.textContent = 'OP'; name.title = 'The person who posted this'; }
  else {
    name.className = 'nick';
    const dot = document.createElement('i'); dot.style.background = `hsl(${k.hue || 0} 65% 60%)`;
    name.append(dot, document.createTextNode(k.name || 'anonymous'));
  }
  who.append(name);
  if (k.mine && !k.admin) { const you = document.createElement('span'); you.className = 'you-l'; you.textContent = '(you)'; who.append(you); }
  const t = document.createElement('span'); t.className = 'cmt-time'; t.textContent = ago(k.created_at);
  who.append(t);
  const b = document.createElement('p'); b.className = 'cmt-body'; b.textContent = k.body;
  d.append(who, b);
  return d;
}

async function openThread(c, thread, setCount) {
  thread.dataset.loaded = '1';
  const list = document.createElement('div'); list.className = 'cmt-list';
  list.innerHTML = '<p class="cmt-empty">Loading…</p>';
  const form = document.createElement('form'); form.className = 'cmt-form';
  const input = document.createElement('textarea');
  input.rows = 1; input.maxLength = 2500;
  input.placeholder = isAdmin ? 'Comment as the admin dude…' : c.mine ? 'Reply as OP…' : 'Add an anonymous comment…';
  const send = document.createElement('button'); send.className = 'post small'; send.type = 'submit'; send.textContent = 'Reply';
  const msg = document.createElement('p'); msg.className = 'toast'; msg.hidden = true;
  form.append(input, send);
  thread.append(list, form, msg);

  const render = (rows) => {
    list.replaceChildren(...rows.map(commentEl));
    if (!rows.length) list.innerHTML = '<p class="cmt-empty">No comments yet.</p>';
  };
  const { data } = await api(`/api/confessions/${c.id}/comments`);
  render(Array.isArray(data) ? data : []);

  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); form.requestSubmit(); }
  });
  input.addEventListener('input', () => { input.style.height = 'auto'; input.style.height = Math.min(input.scrollHeight, 200) + 'px'; });
  form.onsubmit = async (e) => {
    e.preventDefault();
    const body = input.value.trim();
    if (!body || send.disabled) return;
    send.disabled = true;
    const r = await api(`/api/confessions/${c.id}/comments`, { body });
    send.disabled = false;
    if (r.data.status === 'live') {
      input.value = ''; input.style.height = '';
      const res = await api(`/api/confessions/${c.id}/comments`);
      if (Array.isArray(res.data)) { render(res.data); setCount(res.data.length); }
      toast(msg, r.data.message, 'ok');
    } else if (r.data.status === 'held') { input.value = ''; toast(msg, r.data.message, 'warn'); }
    else toast(msg, r.data.message || r.data.error || 'Something went wrong.', 'bad');
  };
}

async function loadNotes() {
  const { data } = await api('/api/notes');
  const box = $('#notes');
  if (!Array.isArray(data) || !data.length) { box.hidden = true; return; }
  box.replaceChildren(...data.map((n) => {
    const d = document.createElement('div'); d.className = 'note-admin';
    const who = document.createElement('div'); who.className = 'cmt-who';
    const name = document.createElement('span'); name.className = 'admin-badge'; name.textContent = 'the admin dude';
    const t = document.createElement('span'); t.className = 'cmt-time'; t.textContent = ago(n.created_at);
    who.append(name, t);
    const b = document.createElement('p'); b.textContent = n.body;
    d.append(who, b); return d;
  }));
  box.hidden = false;
}

function openMenu(el, id) {
  closeMenus();
  const m = document.createElement('div');
  m.className = 'menu';
  const share = document.createElement('button');
  share.textContent = 'Copy link';
  share.onclick = async () => {
    const url = `${location.origin}/?c=${id}`;
    try { if (navigator.share) await navigator.share({ url, title: 'spill.' }); else await navigator.clipboard.writeText(url); share.textContent = 'Copied'; } catch {}
    setTimeout(closeMenus, 700);
  };
  const report = document.createElement('button');
  report.textContent = 'Report';
  report.onclick = async () => {
    if (!confirm('Report this confession? 3 reports takes it down until a moderator checks it.')) return;
    await api(`/api/confessions/${id}/report`, {});
    report.textContent = 'Reported'; setTimeout(closeMenus, 700);
  };
  m.append(share, report);
  el.append(m);
}
function closeMenus() { $$('.menu').forEach((m) => m.remove()); }
document.addEventListener('click', closeMenus);

async function react(id, k, btn, e) {
  const mine = reacted[id] || [];
  if (mine.includes(k)) return;
  reacted[id] = [...mine, k];
  store.set('spill_reacted', reacted);
  const n = Number(btn.dataset.n || 0) + 1;
  btn.dataset.n = n; btn.textContent = `${e} ${n}`; btn.classList.add('on');
  api(`/api/confessions/${id}/react`, { r: k }).catch(() => {});
}

async function api(url, body) {
  const headers = myKey ? { 'x-spill-key': myKey } : {};
  const res = await fetch(url, body ? { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body) } : { headers });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}

async function load(reset = true) {
  const q = new URLSearchParams({ sort: state.sort });
  if (state.cat) q.set('cat', state.cat);
  if (!reset && state.oldest) q.set('before', state.oldest);
  const { data } = await api('/api/confessions?' + q);
  const wall = $('#wall');
  if (reset) wall.replaceChildren();
  const list = [...(data.pinned || []), ...(data.items || [])];
  for (const c of list) wall.append(card(c));
  if (data.cursor) state.oldest = data.cursor;
  $('#more').hidden = state.sort === 'hot' || !data.full;
  $('#empty').hidden = wall.children.length > 0;
}

async function meta() {
  const { data } = await api('/api/meta');
  if (!data.total && data.total !== 0) return;
  $('#total').textContent = data.total.toLocaleString();
  const changed = state.latest && data.latest && data.latest !== state.latest;
  if (changed && window.scrollY > 300) $('#newpill').hidden = false;
  else if (changed && state.sort === 'new' && !state.cat) load();
  state.latest = data.latest;
  if (!data.posting_open) { $('#send').disabled = true; $('#send').textContent = 'Posting paused'; }
}

function toast(el, msg, kind) {
  el.textContent = msg; el.className = 'toast ' + kind; el.hidden = false;
  clearTimeout(el._t); el._t = setTimeout(() => (el.hidden = true), 7000);
}

// composer
$$('.cat').forEach((b) => b.onclick = () => { $$('.cat').forEach((x) => x.classList.remove('on')); b.classList.add('on'); category = b.dataset.cat; });
$('#body').addEventListener('keydown', (e) => {
  // Enter posts, Shift+Enter adds a new line (and don't fire mid-typing in IME keyboards)
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('#composer').requestSubmit(); }
});
$('#body').addEventListener('input', (e) => {
  const n = words(e.target.value);
  $('#count').textContent = `${n} / ${MAX_WORDS} words`;
  $('#count').classList.toggle('over', n > MAX_WORDS);
  e.target.style.height = 'auto'; e.target.style.height = Math.min(e.target.scrollHeight, 420) + 'px';
});
$('#composer').onsubmit = async (e) => {
  e.preventDefault();
  const body = $('#body').value.trim();
  if (!body || $('#send').disabled) return;
  if (words(body) > MAX_WORDS) return toast($('#toast'), `Keep it under ${MAX_WORDS} words.`, 'bad');
  const btn = $('#send'); btn.disabled = true; btn.textContent = 'Posting…';
  const { ok, status, data } = await api('/api/confessions', { body, category, website: $('#website').value });
  btn.disabled = false; btn.textContent = 'Post';
  if (status === 429 || !data.status) return toast($('#toast'), data.error || data.message || 'Something went wrong.', 'bad');
  if (data.status === 'live') { $('#body').value = ''; $('#count').textContent = `0 / ${MAX_WORDS} words`; $('#body').style.height = ''; toast($('#toast'), data.message, 'ok'); state.sort = 'new'; load(); meta(); }
  else if (data.status === 'held') { $('#body').value = ''; toast($('#toast'), data.message, 'warn'); }
  else toast($('#toast'), data.message || data.error, 'bad');
};

// filters
$$('#filters .chip').forEach((b) => b.onclick = () => {
  $$('#filters .chip').forEach((x) => x.classList.remove('on')); b.classList.add('on');
  state.cat = b.dataset.f; state.oldest = null; load();
});
$$('.sort button').forEach((b) => b.onclick = () => {
  $$('.sort button').forEach((x) => x.classList.remove('on')); b.classList.add('on');
  state.sort = b.dataset.s; state.oldest = null; load();
});
$('#more').onclick = () => load(false);
$('#newpill').onclick = () => { $('#newpill').hidden = true; window.scrollTo({ top: $('.filters').offsetTop - 80, behavior: 'smooth' }); load(); };

// subscribe
$('#subForm').onsubmit = async (e) => {
  e.preventDefault();
  const { ok, data } = await api('/api/subscribe', { email: $('#email').value });
  toast($('#subToast'), data.message || data.error, ok ? 'ok' : 'bad');
  if (ok) $('#email').value = '';
};

$('#rulesBtn').onclick = () => $('#rules').showModal();
if (!store.get('spill_seen_rules', false)) { setTimeout(() => $('#rules').showModal(), 900); store.set('spill_seen_rules', true); }

// deep link ?c=<code>
(async () => {
  api('/api/me').then(({ data }) => { isAdmin = !!data.admin; if (isAdmin) $('#adminBar').hidden = false; }).catch(() => {});
  loadNotes();
  await load(); await meta();
  const id = (new URLSearchParams(location.search).get('c') || '').replace(/[^A-Za-z0-9_-]/g, '');
  if (id) {
    let el = document.getElementById('c' + id);
    if (!el) {
      const { ok, data } = await api('/api/confessions/' + id);
      if (ok) { el = card(data); $('#wall').prepend(el); }
    }
    el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    el?.classList.add('flash');
  }
})();
setInterval(meta, 30000);

// light / dark toggle
$('#themeBtn').onclick = () => {
  const next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', next);
  try { localStorage.setItem('spill_theme', next); } catch {}
};
