// spill. — anonymous confession wall (Express; runs on Vercel or locally)
const path = require('node:path');
const fs = require('node:fs');

// Load .env when running locally (Vercel uses its own Environment Variables).
const envFile = path.join(__dirname, '.env');
if (!process.env.VERCEL && fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

const express = require('express');
const crypto = require('node:crypto');
const { q, one, getSetting, setSetting, allSettings, prune } = require('./lib/db');
const { moderate, fingerprint } = require('./lib/moderation');
const { sendConfirmation, maybeSendDigest } = require('./lib/mailer');
const sec = require('./lib/security');
const { alias } = require('./lib/alias');

let waitUntil = (p) => p.catch((e) => console.error(e));
try { const vf = require('@vercel/functions'); if (process.env.VERCEL) waitUntil = (p) => vf.waitUntil(p.catch((e) => console.error(e))); } catch {}

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', true); // Vercel puts the visitor IP in x-forwarded-for
app.use(sec.headers);
app.use(express.json({ limit: '32kb' }));

const CATEGORIES = ['confession', 'crush', 'tea', 'rant', 'shoutout'];
const REACTIONS = { fire: 'r_fire', cry: 'r_cry', skull: 'r_skull', heart: 'r_heart' };
const MAX_WORDS = 1000;
const MAX_LEN = 7000; // characters, safety cap (~1000 words)
const wordCount = (t) => (t.match(/\S+/g) || []).length;
const round5 = () => Math.floor(Date.now() / 3e5) * 3e5; // timestamps fuzzed to 5 min
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

// What the public sees. "id" is a random code, never the real number.
const COLS = `c.*, (SELECT COUNT(*)::int FROM comments k WHERE k.confession_id = c.id AND k.status = 'live') AS n_comments`;
const pub = (c, key) => ({
  id: c.slug, body: c.body, category: c.category, created_at: Number(c.created_at), pinned: !!c.pinned,
  mine: !!(key && c.author_tag && tagFor(key, c.slug) === c.author_tag),
  comments: c.n_comments || 0,
  reactions: { fire: c.r_fire, cry: c.r_cry, skull: c.r_skull, heart: c.r_heart },
});
const newSlug = () => crypto.randomBytes(9).toString('base64url');

// Each browser keeps a random key (made on the visitor's device, never stored here).
// For every post we mix it with that post's code and keep only the scrambled
// result, so the same person is recognisable inside ONE thread but can't be
// linked across different posts.
function viewerKey(req) {
  const k = String(req.get('x-spill-key') || '');
  return /^[A-Za-z0-9_-]{20,64}$/.test(k) ? k : null;
}
const tagFor = (key, slug) => (key ? sec.hmac(process.env.SESSION_SECRET, `author|${key}|${slug}`) : null);
const bySlug = (slug) => one("SELECT id, slug, author_tag FROM confessions WHERE slug=$1 AND status='live'", [String(slug || '').slice(0, 40)]);

// ---------------- Public API ----------------
app.get('/api/confessions', wrap(async (req, res) => {
  const cat = CATEGORIES.includes(req.query.cat) ? req.query.cat : null;
  const sort = req.query.sort === 'hot' ? 'hot' : 'new';
  let before = 2e9;
  if (req.query.before) { const b = await one('SELECT id FROM confessions WHERE slug=$1', [String(req.query.before).slice(0, 40)]); if (b) before = b.id; }
  const catSql = cat ? 'AND c.category = $2' : '';

  let rows;
  if (sort === 'hot') {
    rows = await q(`SELECT ${COLS} FROM confessions c WHERE c.status='live' AND c.id < $1 ${catSql} ORDER BY c.id DESC LIMIT 400`, cat ? [2e9, cat] : [2e9]);
    const now = Date.now();
    const score = (c) => (c.r_fire + c.r_cry + c.r_skull + c.r_heart + 2 * (c.n_comments || 0) + 1) / Math.pow((now - Number(c.created_at)) / 36e5 + 2, 1.4);
    rows = rows.sort((a, b) => score(b) - score(a)).slice(0, 60);
  } else {
    rows = await q(`SELECT ${COLS} FROM confessions c WHERE c.status='live' AND c.id < $1 ${catSql} ORDER BY c.id DESC LIMIT 30`, cat ? [before, cat] : [before]);
  }
  const first = sort === 'new' && before === 2e9 && !cat;
  const pinned = first ? await q(`SELECT ${COLS} FROM confessions c WHERE c.status='live' AND c.pinned=1 ORDER BY c.id DESC LIMIT 3`) : [];
  const items = sort === 'new' && !cat ? rows.filter((r) => !r.pinned) : rows;
  const key = viewerKey(req);
  res.json({ pinned: pinned.map((c) => pub(c, key)), items: items.map((c) => pub(c, key)), cursor: rows.length ? rows[rows.length - 1].slug : null, full: rows.length === 30 });
}));

app.get('/api/confessions/:slug', wrap(async (req, res) => {
  const c = await one(`SELECT ${COLS} FROM confessions c WHERE c.slug=$1 AND c.status='live'`, [String(req.params.slug).slice(0, 40)]);
  return c ? res.json(pub(c, viewerKey(req))) : res.status(404).json({ error: 'Not found' });
}));

app.get('/api/meta', wrap(async (req, res) => {
  const r = await one("SELECT COUNT(*)::int AS total FROM confessions WHERE status='live'");
  const latest = await one("SELECT slug FROM confessions WHERE status='live' ORDER BY id DESC LIMIT 1");
  const open = (await getSetting('posting_open')) === '1';
  res.json({ total: r.total, latest: latest ? latest.slug : '', posting_open: open });
  // Visitors check this every 30 s, so it doubles as the email-notification timer.
  waitUntil(maybeSendDigest());
}));

// Is the person looking at the wall the admin? (lets the admin comment as "the admin dude")
app.get('/api/me', wrap(async (req, res) => res.json({ admin: await sec.isAdmin(req) })));

app.post('/api/confessions', sec.limit('post', Number(process.env.POST_LIMIT || 5), 10 * 6e4), wrap(async (req, res) => {
  const settings = await allSettings();
  if (settings.posting_open !== '1') return res.status(403).json({ error: 'Posting is paused right now.' });
  const body = String(req.body?.body || '').replace(/\r/g, '').replace(/\n{3,}/g, '\n\n').trim();
  const category = CATEGORIES.includes(req.body?.category) ? req.body.category : 'tea';
  if (wordCount(body) > MAX_WORDS || body.length > MAX_LEN) return res.status(400).json({ error: `Keep it under ${MAX_WORDS} words.` });
  if (req.body?.website) return res.json({ status: 'live', message: 'Posted.' }); // honeypot: bots fill hidden fields

  const h = fingerprint(body);
  const dup = await one('SELECT 1 AS x FROM confessions WHERE h=$1 AND created_at > $2', [h, Date.now() - 864e5]);
  const result = dup
    ? { status: 'rejected', reason: 'duplicate', message: 'That one was already posted.' }
    : await moderate(body, settings);
  if (!dup) {
    const slug = newSlug();
    await q('INSERT INTO confessions(body, category, status, mod_reason, h, created_at, slug, author_tag) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
      [body, category, result.status, result.reason, h, round5(), slug, tagFor(viewerKey(req), slug)]);
  }
  res.status(result.status === 'rejected' ? 422 : 200).json({ status: result.status, message: result.message, support: !!result.support });
}));

app.post('/api/confessions/:slug/react', sec.limit('react', 120, 10 * 6e4), wrap(async (req, res) => {
  const col = REACTIONS[req.body?.r];
  const c = await bySlug(req.params.slug);
  if (!col || !c) return res.status(400).json({ error: 'bad reaction' });
  // one of each reaction per person per post per day
  if (await sec.allow(req, `r|${c.id}|${col}`, 1, 864e5)) {
    await q(`UPDATE confessions SET ${col} = ${col} + 1 WHERE id=$1 AND status='live'`, [c.id]);
  }
  res.json({ ok: true });
}));

app.post('/api/confessions/:slug/report', sec.limit('report', 10, 36e5), wrap(async (req, res) => {
  const c = await bySlug(req.params.slug);
  if (c && await sec.allow(req, `rep|${c.id}`, 1, 864e5)) {
    await q('UPDATE confessions SET reports = reports + 1 WHERE id=$1', [c.id]);
    // 3 reports pulls it off the wall until you review it
    await q("UPDATE confessions SET status='held', mod_reason='reported by users' WHERE id=$1 AND status='live' AND reports>=3 AND pinned=0", [c.id]);
  }
  res.json({ ok: true, message: 'Thanks — a moderator will take a look.' });
}));

// ---- Comments ----
const MAX_COMMENT_WORDS = 300;
function pubComment(k, opTag, viewerTag) {
  const op = !!(k.author_tag && opTag && k.author_tag === opTag);
  const a = alias(k.author_tag || `comment-${k.id}`);
  return {
    body: k.body, created_at: Number(k.created_at), admin: !!k.is_admin, op,
    name: k.is_admin ? 'the admin dude' : op ? 'OP' : a.name, hue: a.hue,
    mine: !!(viewerTag && k.author_tag === viewerTag),
  };
}

app.get('/api/confessions/:slug/comments', wrap(async (req, res) => {
  const c = await bySlug(req.params.slug);
  if (!c) return res.status(404).json({ error: 'Not found' });
  const rows = await q("SELECT * FROM comments WHERE confession_id=$1 AND status='live' ORDER BY id ASC LIMIT 300", [c.id]);
  const me = tagFor(viewerKey(req), c.slug);
  res.json(rows.map((k) => pubComment(k, c.author_tag, me)));
}));

app.post('/api/confessions/:slug/comments', sec.limit('comment', 10, 10 * 6e4), wrap(async (req, res) => {
  const settings = await allSettings();
  if (settings.posting_open !== '1') return res.status(403).json({ error: 'Commenting is paused right now.' });
  const c = await bySlug(req.params.slug);
  if (!c) return res.status(404).json({ error: 'That confession is gone.' });
  const body = String(req.body?.body || '').replace(/\r/g, '').replace(/\n{3,}/g, '\n\n').trim();
  if (!body) return res.status(400).json({ error: 'Write something first.' });
  if (wordCount(body) > MAX_COMMENT_WORDS || body.length > 2500) return res.status(400).json({ error: `Keep comments under ${MAX_COMMENT_WORDS} words.` });

  const admin = await sec.isAdmin(req);
  const result = admin
    ? { status: 'live', reason: 'admin', message: 'Posted as the admin dude.' }
    : await moderate(body, settings);
  if (result.status === 'live' && !admin) result.message = 'Comment posted.';
  await q('INSERT INTO comments(confession_id, body, is_admin, status, mod_reason, created_at, author_tag) VALUES($1,$2,$3,$4,$5,$6,$7)',
    [c.id, body, admin ? 1 : 0, result.status, result.reason, round5(), tagFor(viewerKey(req), c.slug)]);
  res.status(result.status === 'rejected' ? 422 : 200).json({ status: result.status, message: result.message, admin });
}));

// ---- Notes from the admin dude ----
app.get('/api/notes', wrap(async (req, res) => {
  const rows = await q('SELECT body, created_at FROM notes ORDER BY id DESC LIMIT 5');
  res.json(rows.map((n) => ({ body: n.body, created_at: Number(n.created_at) })));
}));

app.post('/api/subscribe', sec.limit('sub', 5, 36e5), wrap(async (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/.test(email) || email.length > 200) return res.status(400).json({ error: 'That email doesn’t look right.' });
  const existing = await one('SELECT * FROM subscribers WHERE email=$1', [email]);
  const token = existing?.token || crypto.randomBytes(24).toString('base64url');
  if (!existing) await q('INSERT INTO subscribers(email, token, created_at) VALUES($1,$2,$3)', [email, token, Date.now()]);
  if (!existing?.confirmed) await sendConfirmation(email, token).catch((e) => console.error(e));
  // Same answer either way, so nobody can test whether someone else is subscribed.
  res.json({ ok: true, message: 'Check your inbox to confirm.' });
}));

const page = (title, msg) => `<!doctype html><meta name=viewport content="width=device-width,initial-scale=1"><title>${title}</title><link rel=stylesheet href="/styles.css"><body class="simple"><main class="simple-card"><img src="/logo.svg" alt="spill." width="180"><h1>${title}</h1><p>${msg}</p><a class="btn" href="/">Back to the wall</a></main></body>`;
app.get('/api/confirm', wrap(async (req, res) => {
  const r = await q('UPDATE subscribers SET confirmed=1 WHERE token=$1 RETURNING id', [String(req.query.t || '')]);
  res.send(r.length ? page('You’re subscribed', 'You’ll get an email whenever new confessions drop.') : page('Link expired', 'Try subscribing again from the wall.'));
}));
app.get('/api/unsubscribe', wrap(async (req, res) => {
  await q('DELETE FROM subscribers WHERE token=$1', [String(req.query.t || '')]);
  res.send(page('Unsubscribed', 'No more emails from us. Your email has been deleted.'));
}));
app.post('/api/unsubscribe', wrap(async (req, res) => { // one-click unsubscribe from mail apps
  await q('DELETE FROM subscribers WHERE token=$1', [String(req.query.t || '')]);
  res.sendStatus(200);
}));

// Daily safety net (Vercel Cron, see vercel.json): sends anything still waiting + cleans up.
app.get('/api/cron/daily', wrap(async (req, res) => {
  if (!process.env.CRON_SECRET || req.get('authorization') !== `Bearer ${process.env.CRON_SECRET}`) return res.status(401).end();
  await prune();
  await maybeSendDigest({ force: true });
  res.json({ ok: true });
}));

// ---------------- Admin API ----------------
app.post('/api/admin/login', sec.limit('login', 5, 15 * 6e4), wrap(async (req, res) => {
  const { username = '', password = '' } = req.body || {};
  const okUser = sec.safeEqual(String(username).trim(), process.env.ADMIN_USER || '');
  const okPass = sec.verifyPassword(String(password).trim(), process.env.ADMIN_PASSWORD_HASH);
  if (!(okUser && okPass) || !process.env.ADMIN_USER) {
    await new Promise((r) => setTimeout(r, 600));
    return res.status(401).json({ error: 'Wrong username or password' });
  }
  res.set('Set-Cookie', sec.cookie(await sec.createSession(), sec.SESSION_MS)).json({ ok: true });
}));
app.post('/api/admin/logout', sec.requireAdmin, wrap(async (req, res) => {
  await setSetting('session_epoch', String(Date.now())); // signs out every device
  res.set('Set-Cookie', sec.cookie('x', 0)).json({ ok: true });
}));
app.get('/api/admin/me', sec.requireAdmin, (req, res) => res.json({ ok: true }));

app.get('/api/admin/confessions', sec.requireAdmin, wrap(async (req, res) => {
  const status = ['live', 'held', 'rejected'].includes(req.query.status) ? req.query.status : 'held';
  const term = String(req.query.q || '').trim();
  const rows = term
    ? await q('SELECT * FROM confessions WHERE status=$1 AND body ILIKE $2 ORDER BY id DESC LIMIT 200', [status, `%${term}%`])
    : await q('SELECT * FROM confessions WHERE status=$1 ORDER BY id DESC LIMIT 200', [status]);
  res.json(rows.map((r) => ({ ...r, created_at: Number(r.created_at) })));
}));

app.post('/api/admin/confessions/:id/:action', sec.requireAdmin, wrap(async (req, res) => {
  const id = Number(req.params.id) || 0;
  const actions = {
    approve: "UPDATE confessions SET status='live', mod_reason='approved by admin', reports=0 WHERE id=$1",
    reject: "UPDATE confessions SET status='rejected', mod_reason='rejected by admin', pinned=0 WHERE id=$1",
    hide: "UPDATE confessions SET status='held', mod_reason='hidden by admin', pinned=0 WHERE id=$1",
    pin: "UPDATE confessions SET pinned=1 WHERE id=$1 AND status='live'",
    unpin: 'UPDATE confessions SET pinned=0 WHERE id=$1',
    delete: 'DELETE FROM confessions WHERE id=$1',
  };
  const sql = actions[req.params.action];
  if (!sql) return res.status(400).json({ error: 'unknown action' });
  await q(sql, [id]);
  res.json({ ok: true });
}));

app.post('/api/admin/edit/:id', sec.requireAdmin, wrap(async (req, res) => {
  const body = String(req.body?.body || '').trim().slice(0, MAX_LEN);
  if (!body) return res.status(400).json({ error: 'empty' });
  await q('UPDATE confessions SET body=$1 WHERE id=$2', [body, Number(req.params.id) || 0]);
  res.json({ ok: true });
}));

app.get('/api/admin/stats', sec.requireAdmin, wrap(async (req, res) => {
  const c = await one(`SELECT
    COUNT(*) FILTER (WHERE status='live')::int AS live,
    COUNT(*) FILTER (WHERE status='held')::int AS held,
    COUNT(*) FILTER (WHERE status='rejected')::int AS rejected,
    COUNT(*) FILTER (WHERE created_at > $1)::int AS today FROM confessions`, [Date.now() - 864e5]);
  const s = await one('SELECT COUNT(*)::int AS n FROM subscribers WHERE confirmed=1');
  const k = await one("SELECT COUNT(*)::int AS n FROM comments WHERE status='held'");
  res.json({ ...c, held_comments: k.n, subscribers: s.n, ai: !!(process.env.OPENAI_API_KEY || process.env.ANTHROPIC_API_KEY), email: !!(process.env.RESEND_API_KEY || (process.env.GMAIL_USER && process.env.GMAIL_APP_PASSWORD)), settings: await allSettings() });
}));
app.post('/api/admin/settings', sec.requireAdmin, wrap(async (req, res) => {
  const b = req.body || {};
  if ('approval_mode' in b) await setSetting('approval_mode', b.approval_mode ? '1' : '0');
  if ('posting_open' in b) await setSetting('posting_open', b.posting_open ? '1' : '0');
  if ('extra_banned' in b) await setSetting('extra_banned', String(b.extra_banned).slice(0, 4000));
  res.json({ ok: true, settings: await allSettings() });
}));

// Admin: comments
app.get('/api/admin/comments', sec.requireAdmin, wrap(async (req, res) => {
  const status = ['live', 'held', 'rejected'].includes(req.query.status) ? req.query.status : 'held';
  const rows = await q(`SELECT k.*, c.body AS confession, c.id AS cid FROM comments k JOIN confessions c ON c.id = k.confession_id
    WHERE k.status=$1 ORDER BY k.id DESC LIMIT 200`, [status]);
  res.json(rows.map((r) => ({ ...r, created_at: Number(r.created_at) })));
}));
app.post('/api/admin/comments/:id/:action', sec.requireAdmin, wrap(async (req, res) => {
  const id = Number(req.params.id) || 0;
  const actions = {
    approve: "UPDATE comments SET status='live', mod_reason='approved by admin' WHERE id=$1",
    reject: "UPDATE comments SET status='rejected', mod_reason='rejected by admin' WHERE id=$1",
    delete: 'DELETE FROM comments WHERE id=$1',
  };
  if (!actions[req.params.action]) return res.status(400).json({ error: 'unknown action' });
  await q(actions[req.params.action], [id]);
  res.json({ ok: true });
}));
app.post('/api/admin/confessions/:id/comment', sec.requireAdmin, wrap(async (req, res) => {
  const body = String(req.body?.body || '').trim().slice(0, 2500);
  if (!body) return res.status(400).json({ error: 'empty' });
  await q("INSERT INTO comments(confession_id, body, is_admin, status, mod_reason, created_at) VALUES($1,$2,1,'live','admin',$3)",
    [Number(req.params.id) || 0, body, round5()]);
  res.json({ ok: true });
}));

// Admin: notes shown at the top of the wall
app.get('/api/admin/notes', sec.requireAdmin, wrap(async (req, res) => {
  const rows = await q('SELECT * FROM notes ORDER BY id DESC LIMIT 50');
  res.json(rows.map((n) => ({ ...n, created_at: Number(n.created_at) })));
}));
app.post('/api/admin/notes', sec.requireAdmin, wrap(async (req, res) => {
  const body = String(req.body?.body || '').trim().slice(0, 1000);
  if (!body) return res.status(400).json({ error: 'empty' });
  await q('INSERT INTO notes(body, created_at) VALUES($1,$2)', [body, Date.now()]);
  res.json({ ok: true });
}));
app.post('/api/admin/notes/:id/delete', sec.requireAdmin, wrap(async (req, res) => {
  await q('DELETE FROM notes WHERE id=$1', [Number(req.params.id) || 0]);
  res.json({ ok: true });
}));

// ---------------- Pages ----------------
// On Vercel, files in /public are served directly; these lines are for local runs.
app.get('/admin', (req, res) => res.sendFile(path.join(__dirname, 'public', 'admin.html')));
app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'] }));
app.use((req, res) => res.status(404).send(page('Nothing here', 'This page doesn’t exist.')));
app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).json({ error: 'Something broke on our side. Try again in a moment.' });
});

module.exports = app;

if (!process.env.VERCEL) {
  const port = Number(process.env.PORT || 3000);
  app.listen(port, () => {
    console.log(`spill. running on http://localhost:${port}`);
    if (!process.env.SESSION_SECRET) console.warn('⚠ SESSION_SECRET not set — the site will not work.');
    if (!process.env.DATABASE_URL) console.log('ℹ No DATABASE_URL — using the local test database in ./data');
    if (!process.env.ANTHROPIC_API_KEY) console.log('ℹ No ANTHROPIC_API_KEY — moderation bot runs on local rules only.');
    if (!process.env.RESEND_API_KEY) console.log('ℹ No RESEND_API_KEY — emails are printed here instead of sent.');
  });
}
