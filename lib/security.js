// Rate limiting, admin login and security headers.
const crypto = require('node:crypto');
const { q, getSetting } = require('./db');

function secret() {
  const s = process.env.SESSION_SECRET;
  if (!s || s.length < 32) throw new Error('SESSION_SECRET must be set (at least 32 random characters).');
  return s;
}
const hmac = (key, data) => crypto.createHmac('sha256', key).update(data).digest('base64url');

// ---------- Anonymous rate limiting ----------
// To stop one person flooding the wall without knowing who they are, the IP
// is scrambled with a secret key that changes every day, and only that
// scrambled code is stored. Codes are deleted after 24 hours and have no link to any post.
function anonKey(req, scope) {
  const day = new Date().toISOString().slice(0, 10);
  return hmac(hmac(secret(), 'day|' + day), scope + '|' + (req.ip || ''));
}
async function allow(req, scope, max, windowMs) {
  const k = anonKey(req, scope);
  const now = Date.now();
  const r = await q('SELECT COUNT(*)::int AS n FROM hits WHERE k = $1 AND t > $2', [k, now - windowMs]);
  if (r[0].n >= max) return false;
  await q('INSERT INTO hits(k, t) VALUES($1, $2)', [k, now]);
  return true;
}
function limit(scope, max, windowMs) {
  return async (req, res, next) => {
    try {
      if (!(await allow(req, scope, max, windowMs))) return res.status(429).json({ error: 'Slow down a little — try again in a few minutes.' });
      next();
    } catch (e) { next(e); }
  };
}

// ---------- Admin login ----------
// The password is stored only as a scrypt hash (ADMIN_PASSWORD_HASH).
function hashPassword(pw) {
  const s = crypto.randomBytes(16);
  const h = crypto.scryptSync(pw, s, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$${s.toString('base64')}$${h.toString('base64')}`;
}
function verifyPassword(pw, stored) {
  try {
    const [, s, h] = (stored || '').split('$');
    const want = Buffer.from(h, 'base64');
    const got = crypto.scryptSync(pw, Buffer.from(s, 'base64'), want.length, { N: 16384, r: 8, p: 1 });
    return crypto.timingSafeEqual(want, got);
  } catch { return false; }
}
function safeEqual(a, b) {
  const x = crypto.createHash('sha256').update(String(a)).digest();
  const y = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(x, y);
}

// Sessions are signed tokens (works across Vercel's many server copies).
const SESSION_MS = 8 * 36e5;
async function createSession() {
  const exp = Date.now() + SESSION_MS;
  const epoch = await getSetting('session_epoch');
  return `${exp}.${hmac(secret(), `admin|${exp}|${epoch}`)}`;
}
function readCookie(req, name) {
  const m = (req.headers.cookie || '').match(new RegExp('(?:^|; )' + name + '=([^;]+)'));
  return m ? m[1] : null;
}
async function isAdmin(req) {
  try {
    const t = readCookie(req, 'spill_admin') || '';
    const [exp, sig] = t.split('.');
    if (!exp || !sig || Number(exp) <= Date.now()) return false;
    const epoch = await getSetting('session_epoch');
    return safeEqual(sig, hmac(secret(), `admin|${exp}|${epoch}`));
  } catch { return false; }
}
async function requireAdmin(req, res, next) {
  try {
    const t = readCookie(req, 'spill_admin') || '';
    const [exp, sig] = t.split('.');
    const epoch = await getSetting('session_epoch');
    const ok = exp && sig && Number(exp) > Date.now() && safeEqual(sig, hmac(secret(), `admin|${exp}|${epoch}`));
    if (!ok) return res.status(401).json({ error: 'Not logged in' });
    // CSRF guard: admin changes must come from our own page.
    if (req.method !== 'GET' && req.get('x-spill-admin') !== '1') return res.status(403).json({ error: 'Bad request' });
    next();
  } catch (e) { next(e); }
}
function cookie(value, maxAgeMs) {
  const secure = process.env.VERCEL || process.env.NODE_ENV === 'production' ? '; Secure' : '';
  return `spill_admin=${value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${Math.floor(maxAgeMs / 1000)}${secure}`;
}

// ---------- Headers ----------
const CSP = "default-src 'self'; script-src 'self'; style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";
function headers(req, res, next) {
  res.set({
    'Content-Security-Policy': CSP,
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), interest-cohort=()',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
    'Cache-Control': 'no-store',
  });
  next();
}

module.exports = { isAdmin, limit, allow, hashPassword, verifyPassword, safeEqual, createSession, requireAdmin, readCookie, cookie, headers, SESSION_MS, hmac };
