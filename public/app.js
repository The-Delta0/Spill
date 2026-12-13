// spill. front-end — no trackers, no analytics, no cookies.
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const LABEL = { crush: '💘 crush', tea: '☕ tea', rant: '😤 rant', wholesome: '🌱 wholesome', shoutout: '📣 shoutout' };
const EMOJI = { fire: '🔥', cry: '😭', skull: '💀', heart: '❤️' };

const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
};
let reacted = store.get('spill_reacted', {});
let state = { cat: '', sort: 'new', oldest: null, latest: 0 };
let category = 'crush';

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
  el.style.setProperty('--r', `${((c.id * 37) % 7) - 3}deg`);

  const meta = document.createElement('div');
  meta.className = 'meta';
  const left = document.createElement('span');
  left.innerHTML = `<span class="num"></span> · <span class="cat-l"></span>`;
  left.querySelector('.num').textContent = (c.pinned ? '📌 ' : '') + '#' + c.id;
  left.querySelector('.cat-l').textContent = LABEL[c.category] || c.category;
  const time = document.createElement('span');
  time.textContent = ago(c.created_at);
  meta.append(left, time);

  const p = document.createElement('p');
  p.className = 'text' + (c.body.length > 220 ? ' long' : '');
  p.textContent = c.body; // textContent = no HTML injection possible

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
  const more = document.createElement('button');
  more.className = 'more-btn'; more.type = 'button'; more.textContent = '⋯'; more.setAttribute('aria-label', 'More');
  more.onclick = (ev) => { ev.stopPropagation(); openMenu(el, c.id); };
  acts.append(more);

  el.append(meta, p, acts);
  return el;
}

function openMenu(el, id) {
  closeMenus();
  const m = document.createElement('div');
  m.className = 'menu';
  const share = document.createElement('button');
  share.textContent = '🔗 Copy link';
  share.onclick = async () => {
    const url = `${location.origin}/?c=${id}`;
    try { if (navigator.share) await navigator.share({ url, title: `spill. #${id}` }); else await navigator.clipboard.writeText(url); share.textContent = '✓ Copied'; } catch {}
    setTimeout(closeMenus, 700);
  };
  const report = document.createElement('button');
  report.textContent = '🚩 Report';
  report.onclick = async () => {
    if (!confirm('Report this confession? 3 reports takes it down until a moderator checks it.')) return;
    await api(`/api/confessions/${id}/report`, {});
    report.textContent = '✓ Reported'; setTimeout(closeMenus, 700);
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
  const res = await fetch(url, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {});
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
  if (state.latest && data.latest > state.latest && window.scrollY > 300) $('#newpill').hidden = false;
  else if (state.latest && data.latest > state.latest && state.sort === 'new' && !state.cat) load();
  state.latest = data.latest;
  if (!data.posting_open) { $('#send').disabled = true; $('#send').textContent = 'Posting paused'; }
}

function toast(el, msg, kind) {
  el.textContent = msg; el.className = 'toast ' + kind; el.hidden = false;
  clearTimeout(el._t); el._t = setTimeout(() => (el.hidden = true), 7000);
}

// composer
$$('.cat').forEach((b) => b.onclick = () => { $$('.cat').forEach((x) => x.classList.remove('on')); b.classList.add('on'); category = b.dataset.cat; });
$('#body').addEventListener('input', (e) => { $('#count').textContent = `${e.target.value.length}/500`; });
$('#composer').onsubmit = async (e) => {
  e.preventDefault();
  const body = $('#body').value.trim();
  if (!body) return;
  const btn = $('#send'); btn.disabled = true; btn.textContent = 'Spilling…';
  const { ok, status, data } = await api('/api/confessions', { body, category, website: $('#website').value });
  btn.disabled = false; btn.textContent = 'Spill it ☕';
  if (status === 429 || !data.status) return toast($('#toast'), data.error || data.message || 'Something went wrong.', 'bad');
  if (data.status === 'live') { $('#body').value = ''; $('#count').textContent = '0/500'; toast($('#toast'), data.message, 'ok'); state.sort = 'new'; load(); meta(); }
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

// deep link ?c=123
(async () => {
  await load(); await meta();
  const id = new URLSearchParams(location.search).get('c');
  if (id) {
    let el = $('#c' + Number(id));
    if (!el) {
      const { ok, data } = await api('/api/confessions/' + Number(id));
      if (ok) { el = card(data); $('#wall').prepend(el); }
    }
    el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    el?.classList.add('flash');
  }
})();
setInterval(meta, 30000);
