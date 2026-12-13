// Postgres storage.
// - On Vercel: Neon Postgres (DATABASE_URL is added automatically when you
//   connect a Neon database in the Vercel "Storage" tab).
// - On your own computer with no DATABASE_URL: a built-in local Postgres
//   (PGlite) saved in ./data, so you can test without any accounts.
//
// PRIVACY: nothing in the confessions table can identify a poster — no IPs,
// no devices, no accounts. Subscriber emails live in a separate table with no
// link to any confession.
const path = require('node:path');

let runner;
function getRunner() {
  if (runner) return runner;
  const url = process.env.DATABASE_URL || process.env.POSTGRES_URL;
  if (url) {
    const { neon } = require('@neondatabase/serverless');
    const sql = neon(url);
    runner = (text, params = []) => sql.query(text, params);
  } else {
    const { PGlite } = require('@electric-sql/pglite');
    const pg = new PGlite(process.env.LOCAL_DB_DIR || path.join(__dirname, '..', 'data'));
    runner = async (text, params = []) => (await pg.query(text, params)).rows;
  }
  return runner;
}

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS confessions (
    id          SERIAL PRIMARY KEY,
    body        TEXT NOT NULL,
    category    TEXT NOT NULL,
    status      TEXT NOT NULL,                 -- live | held | rejected
    mod_reason  TEXT,
    h           TEXT,                          -- content fingerprint (spots duplicate posts)
    created_at  DOUBLE PRECISION NOT NULL,     -- rounded to 5 min on purpose
    pinned      INT NOT NULL DEFAULT 0,
    reports     INT NOT NULL DEFAULT 0,
    r_fire      INT NOT NULL DEFAULT 0,
    r_cry       INT NOT NULL DEFAULT 0,
    r_skull     INT NOT NULL DEFAULT 0,
    r_heart     INT NOT NULL DEFAULT 0,
    notified    INT NOT NULL DEFAULT 0
  )`,
  `CREATE INDEX IF NOT EXISTS idx_conf_status ON confessions(status, id)`,
  `CREATE INDEX IF NOT EXISTS idx_conf_h ON confessions(h)`,
  `CREATE TABLE IF NOT EXISTS subscribers (
    id         SERIAL PRIMARY KEY,
    email      TEXT UNIQUE NOT NULL,
    token      TEXT UNIQUE NOT NULL,
    confirmed  INT NOT NULL DEFAULT 0,
    created_at DOUBLE PRECISION NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT)`,
  // Anti-spam counters: scrambled codes only, deleted after 24 h. Not linked to posts.
  `CREATE TABLE IF NOT EXISTS hits (k TEXT NOT NULL, t DOUBLE PRECISION NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS idx_hits ON hits(k, t)`,

  // --- v2 (safe on an existing database: only adds, never removes) ---
  // Public posts get a random code instead of a number, so nobody can tell posts were removed.
  `ALTER TABLE confessions ADD COLUMN IF NOT EXISTS slug TEXT`,
  `UPDATE confessions SET slug = substr(md5(random()::text || clock_timestamp()::text || id::text), 1, 12) WHERE slug IS NULL`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_conf_slug ON confessions(slug)`,
  `CREATE TABLE IF NOT EXISTS comments (
    id            SERIAL PRIMARY KEY,
    confession_id INT NOT NULL REFERENCES confessions(id) ON DELETE CASCADE,
    body          TEXT NOT NULL,
    is_admin      INT NOT NULL DEFAULT 0,
    status        TEXT NOT NULL,              -- live | held | rejected
    mod_reason    TEXT,
    created_at    DOUBLE PRECISION NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_comments ON comments(confession_id, status, id)`,
  // --- v3: per-post nicknames (scrambled per post, never a real identity) ---
  `ALTER TABLE confessions ADD COLUMN IF NOT EXISTS author_tag TEXT`,
  `ALTER TABLE comments ADD COLUMN IF NOT EXISTS author_tag TEXT`,
  `CREATE TABLE IF NOT EXISTS notes (
    id         SERIAL PRIMARY KEY,
    body       TEXT NOT NULL,
    created_at DOUBLE PRECISION NOT NULL
  )`,
];

let ready;
function init() {
  if (!ready) {
    ready = (async () => { for (const s of SCHEMA) await getRunner()(s); })()
      .catch((e) => { ready = null; throw e; });
  }
  return ready;
}

async function q(text, params) {
  await init();
  return getRunner()(text, params);
}
const one = async (text, params) => (await q(text, params))[0];

const DEFAULTS = {
  approval_mode: '0',  // 1 = every post waits for admin approval
  extra_banned: '',    // comma-separated words added from the admin panel
  posting_open: '1',   // 0 = wall is read-only (e.g. during exams)
  session_epoch: '1',  // bumped on logout to sign out every device
  last_digest: '0',
};
async function allSettings() {
  const out = { ...DEFAULTS };
  for (const r of await q('SELECT key, value FROM settings')) out[r.key] = r.value;
  return out;
}
async function getSetting(key) {
  const r = await one('SELECT value FROM settings WHERE key = $1', [key]);
  return r ? r.value : DEFAULTS[key];
}
async function setSetting(key, value) {
  await q('INSERT INTO settings(key, value) VALUES($1, $2) ON CONFLICT(key) DO UPDATE SET value = EXCLUDED.value', [key, String(value)]);
}

async function prune() {
  await q('DELETE FROM hits WHERE t < $1', [Date.now() - 864e5]);
  await q("DELETE FROM confessions WHERE status = 'rejected' AND created_at < $1", [Date.now() - 7 * 864e5]);
}

module.exports = { q, one, getSetting, setSetting, allSettings, prune, DEFAULTS };
