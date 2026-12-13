// Email via Resend (https://resend.com — free tier: 3,000 emails/month).
// Without RESEND_API_KEY, emails are printed to the console (handy for testing).
//
// PRIVACY: notifications go out in batches (every NOTIFY_EVERY_MIN minutes),
// never the instant someone posts — so nobody can match "email arrived at 10:42"
// with "I saw X on their phone at 10:42".
const { q, getSetting } = require('./db');

const SITE = () => (process.env.SITE_URL || 'http://localhost:3000').replace(/\/$/, '');
const FROM = () => process.env.MAIL_FROM || 'spill. <onboarding@resend.dev>';

// Two ways to send, both optional:
//  - Gmail (free): set GMAIL_USER and GMAIL_APP_PASSWORD
//  - Resend: set RESEND_API_KEY (needs your own domain to email other people)
// With neither, emails are printed to the server log (handy for testing).
let gmail;
function gmailTransport() {
  if (!gmail) {
    const nodemailer = require('nodemailer');
    gmail = nodemailer.createTransport({
      service: 'gmail',
      pool: true,
      maxConnections: 2,
      auth: { user: process.env.GMAIL_USER, pass: (process.env.GMAIL_APP_PASSWORD || '').replace(/\s+/g, '') },
    });
  }
  return gmail;
}

async function send(messages) {
  if (!messages.length) return;
  if (process.env.GMAIL_USER && process.env.GMAIL_APP_PASSWORD) {
    const from = process.env.MAIL_FROM || `spill. <${process.env.GMAIL_USER}>`;
    for (const m of messages) {
      try {
        await gmailTransport().sendMail({ from, to: m.to, subject: m.subject, text: m.text, html: m.html, headers: m.headers });
      } catch (e) { console.error('Gmail send failed:', e.message); }
    }
    return;
  }
  const key = process.env.RESEND_API_KEY;
  if (!key) {
    for (const m of messages) console.log(`\n[email → ${m.to}] ${m.subject}\n${m.text}\n`);
    return;
  }
  for (let i = 0; i < messages.length; i += 100) {
    const chunk = messages.slice(i, i + 100).map((m) => ({ from: FROM(), ...m, to: [m.to] }));
    const res = await fetch('https://api.resend.com/emails/batch', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify(chunk),
    });
    if (!res.ok) console.error('Resend error', res.status, await res.text());
  }
}

const esc = (s) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const shell = (inner) => `<div style="font-family:Arial,sans-serif;max-width:520px;margin:auto;background:#FBF7F2;color:#2A211C;border:1px solid #EDE4DA;padding:28px;border-radius:18px">
  <div style="font-family:Georgia,serif;font-size:30px;font-weight:600">spill<span style="color:#E0533D">.</span></div>${inner}</div>`;

async function sendConfirmation(email, token) {
  const link = `${SITE()}/api/confirm?t=${token}`;
  await send([{
    to: email,
    subject: 'Confirm your spill. notifications ☕',
    text: `Tap to confirm you want emails when new confessions drop: ${link}\n\nDidn't ask for this? Just ignore this email.`,
    html: shell(`<p style="font-size:16px">Tap below to get an email whenever new confessions drop.</p>
      <a href="${link}" style="display:inline-block;background:#E0533D;color:#fff;padding:12px 22px;border-radius:999px;text-decoration:none;font-weight:700">Yes, notify me</a>
      <p style="color:#7D7068;font-size:12px;margin-top:20px">Didn’t ask for this? Ignore this email and nothing happens.</p>`),
  }]);
}

// Sends one email listing new confessions, at most once every NOTIFY_EVERY_MIN
// minutes, and only after the newest one has waited that long. A post never
// triggers an instant email, so nobody can tell from the timing who posted it.
async function maybeSendDigest({ force = false } = {}) {
  const every = Math.max(1, Number(process.env.NOTIFY_EVERY_MIN || 15)) * 6e4;
  const now = Date.now();
  const oldest = await q("SELECT MIN(created_at) AS t FROM confessions WHERE status='live' AND notified=0");
  if (!oldest[0] || oldest[0].t == null) return;
  if (!force && now - Number(oldest[0].t) < every) return;
  // Claim the send atomically so two server copies never both send.
  const last = Number(await getSetting('last_digest')) || 0;
  if (!force && now - last < every) return;
  const claimed = await q(
    `INSERT INTO settings(key, value) VALUES('last_digest', $1)
     ON CONFLICT(key) DO UPDATE SET value = EXCLUDED.value WHERE settings.value = $2 OR settings.value IS NULL
     RETURNING key`, [String(now), String(last)]);
  if (!claimed.length) return;

  const posts = await q("UPDATE confessions SET notified=1 WHERE status='live' AND notified=0 RETURNING id, body");
  if (!posts.length) return;
  const subs = await q('SELECT email, token FROM subscribers WHERE confirmed=1');
  if (!subs.length) return;
  posts.sort((a, b) => b.id - a.id);

  const n = posts.length;
  const preview = posts.slice(0, 3)
    .map((p) => `<div style="background:#FFFFFF;border:1px solid #EDE4DA;border-radius:12px;padding:12px 14px;margin:10px 0">
      <b style="color:#E0533D">#${p.id}</b> ${esc(p.body.length > 140 ? p.body.slice(0, 140) + '…' : p.body)}</div>`).join('');
  const subject = n === 1 ? 'Someone just spilled ☕ 1 new confession' : `${n} new confessions just dropped ☕`;

  await send(subs.map((s) => ({
    to: s.email,
    subject,
    text: `${subject}\nRead them: ${SITE()}\n\nUnsubscribe: ${SITE()}/api/unsubscribe?t=${s.token}`,
    html: shell(`<p style="font-size:16px">${subject}</p>${preview}
      <a href="${SITE()}" style="display:inline-block;background:#E0533D;color:#fff;padding:12px 22px;border-radius:999px;text-decoration:none;font-weight:700">Open the wall</a>
      <p style="color:#7D7068;font-size:12px;margin-top:20px"><a style="color:#7D7068" href="${SITE()}/api/unsubscribe?t=${s.token}">Unsubscribe</a></p>`),
    headers: { 'List-Unsubscribe': `<${SITE()}/api/unsubscribe?t=${s.token}>` },
  })));
}

module.exports = { sendConfirmation, maybeSendDigest };
