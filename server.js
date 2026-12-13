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
const { q, one, getSetting, setSetting, allSettings, prune } = require('./lib/db');
const { moderate, fingerprint } = require('./lib/moderation');
const { sendConfirmation, maybeSendDigest } = require('./lib/mailer');
const sec = require('./lib/security');

let waitUntil = (p) => p.catch((e) => console.error(e));
try { const vf = require('@vercel/functions'); if (process.env.VERCEL) waitUntil = (p) => vf.waitUntil(p.catch((e) => console.error(e))); } catch {}

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', true); // Vercel puts the visitor IP in x-forwarded-for
app.use(sec.headers);
app.use(express.json({ limit: '32kb' }));

const CATEGORIES = ['crush', 'tea', 'rant', 'shoutout'];
const REACTIONS = { fire: 'r_fire', cry: 'r_cry', skull: 'r_skull', heart: 'r_heart' };
const MAX_WORDS = 1000;
const MAX_LEN = 7000; // characters, safety cap (~1000 words)
const wordCount = (t) => (t.match(/\S+/g) || []).length;
const round5 = () => Math.floor(Date.now() / 3e5) * 3e5; // timestamps fuzzed to 5 min
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

const pub = (c) => ({
  id: c.id, body: c.body, category: c.category, created_at: Number(c.created_at), pinned: !!c.pinned,
  reactions: { fire: c.r_fire, cry: c.r_cry, skull: c.r_skull, heart: c.r_heart },
});

// ---------------- Public API ----------------
app.get('/api/confessions', wrap(async (req, res) => {
  const cat = CATEGORIES.includes(req.query.cat) ? req.query.cat : null;
  const sort = req.query.sort === 'hot' ? 'hot' : 'new';
  const before = Number(req.query.before) || 2e9;
  const catSql = cat ? 'AND category = $2' : '';

  let rows;
  if (sort === 'hot') {
    rows = await q(`SELECT * FROM confessions WHERE status='live' AND id < $1 ${catSql} ORDER BY id DESC LIMIT 400`, cat ? [2e9, cat] : [2e9]);
    const now = Date.now();
    const score = (c) => (c.r_fire + c.r_cry + c.r_skull + c.r_heart + 1) / Math.pow((now - Number(c.created_at)) / 36e5 + 2, 1.4);
    rows = rows.sort((a, b) => score(b) - score(a)).slice(0, 60);
  } else {
    rows = await q(`SELECT * FROM confessions WHERE status='live' AND id < $1 ${catSql} ORDER BY id DESC LIMIT 30`, cat ? [before, cat] : [before]);
  }
  const first = sort === 'new' && before === 2e9 && !cat;
  const pinned = first ? await q("SELECT * FROM confessions WHERE status='live' AND pinned=1 ORDER BY id DESC LIMIT 3") : [];
  const items = sort === 'new' && !cat ? rows.filter((r) => !r.pinned) : rows;
  res.json({ pinned: pinned.map(pub), items: items.map(pub), cursor: rows.length ? rows[rows.length - 1].id : null, full: rows.length === 30 });
}));

app.get('/api/confessions/:id', wrap(async (req, res) => {
  const c = await one("SELECT * FROM confessions WHERE id=$1 AND status='live'", [Number(req.params.id) || 0]);
  return c ? res.json(pub(c)) : res.status(404).json({ error: 'Not found' });
}));

app.get('/api/meta', wrap(async (req, res) => {
  const r = await one("SELECT COUNT(*)::int AS total, COALESCE(MAX(id),0)::int AS latest FROM confessions WHERE status='live'");
  const open = (await getSetting('posting_open')) === '1';
  res.json({ total: r.total, latest: r.latest, posting_open: open });
  // Visitors check this every 30 s, so it doubles as the email-notification timer.
  waitUntil(maybeSendDigest());
}));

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
    await q('INSERT INTO confessions(body, category, status, mod_reason, h, created_at) VALUES($1,$2,$3,$4,$5,$6)',
      [body, category, result.status, result.reason, h, round5()]);
  }
  res.status(result.status === 'rejected' ? 422 : 200).json({ status: result.status, message: result.message, support: !!result.support });
}));

app.post('/api/confessions/:id/react', sec.limit('react', 120, 10 * 6e4), wrap(async (req, res) => {
  const col = REACTIONS[req.body?.r];
  const id = Number(req.params.id);
  if (!col || !id) return res.status(400).json({ error: 'bad reaction' });
  // one of each reaction per person per post per day
  if (await sec.allow(req, `r|${id}|${col}`, 1, 864e5)) {
    await q(`UPDATE confessions SET ${col} = ${col} + 1 WHERE id=$1 AND status='live'`, [id]);
  }
  res.json({ ok: true });
}));

app.post('/api/confessions/:id/report', sec.limit('report', 10, 36e5), wrap(async (req, res) => {
  const id = Number(req.params.id) || 0;
  if (await sec.allow(req, `rep|${id}`, 1, 864e5)) {
    await q('UPDATE confessions SET reports = reports + 1 WHERE id=$1', [id]);
    // 3 reports pulls it off the wall until you review it
    await q("UPDATE confessions SET status='held', mod_reason='reported by users' WHERE id=$1 AND status='live' AND reports>=3 AND pinned=0", [id]);
  }
  res.json({ ok: true, message: 'Thanks — a moderator will take a look.' });
}));

app.post('/api/subscribe', sec.limit('sub', 5, 36e5), wrap(async (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/.test(email) || email.length > 200) return res.status(400).json({ error: 'That email doesn’t look right.' });
  const existing = await one('SELECT * FROM subscribers WHERE email=$1', [email]);
  const token = existing?.token || require('node:crypto').randomBytes(24).toString('base64url');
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
  res.json({ ...c, subscribers: s.n, ai: !!(process.env.OPENAI_API_KEY || process.env.ANTHROPIC_API_KEY), email: !!(process.env.RESEND_API_KEY || (process.env.GMAIL_USER && process.env.GMAIL_APP_PASSWORD)), settings: await allSettings() });
}));
app.post('/api/admin/settings', sec.requireAdmin, wrap(async (req, res) => {
  const b = req.body || {};
  if ('approval_mode' in b) await setSetting('approval_mode', b.approval_mode ? '1' : '0');
  if ('posting_open' in b) await setSetting('posting_open', b.posting_open ? '1' : '0');
  if ('extra_banned' in b) await setSetting('extra_banned', String(b.extra_banned).slice(0, 4000));
  res.json({ ok: true, settings: await allSettings() });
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
