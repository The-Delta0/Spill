// The moderation bot.
// Layer 1: fast local rules (spam, gibberish, links, personal info, word lists).
// Layer 2: optional AI check with Claude (set ANTHROPIC_API_KEY) that understands
//          context — e.g. a sweet crush note vs. a post meant to humiliate someone.
//
// Outcomes:  live     -> shows on the wall right away
//            held     -> waits in the admin queue (you approve or reject)
//            rejected -> never shown (kept 7 days so you can override)
const crypto = require('node:crypto');

// --- word lists (edit freely; you can also add words from the admin panel) ---
// Explicit sexual terms: blocked. Flirty / romantic / "a little spicy" is fine.
const EXPLICIT = [
  'porn', 'nudes', 'nude pics', 'send nudes', 'blowjob', 'handjob', 'dick pic',
  'sex tape', 'onlyfans', 'horny', 'cum', 'pussy', 'boobs', 'tits', 'naked pics',
];
// Hate slurs: blocked. Add any others relevant to your school.
const SLURS = ['nigger', 'nigga', 'faggot', 'fag', 'retard', 'tranny', 'chink', 'paki', 'kys'];
// Threats / violence / weapons: held for a human to look at.
const THREATS = [
  'kill you', 'gonna kill', 'shoot up', 'bring a gun', 'bomb the', 'stab', 'beat you up',
  'jump him', 'jump her', 'hurt you',
];
// Self-harm signals: held, and the poster sees a supportive message.
const SELF_HARM = [
  'kill myself', 'want to die', 'end my life', 'suicide', 'cut myself', 'self harm',
  'self-harm', 'no reason to live', 'better off dead',
];

const URL_RE = /(https?:\/\/|www\.|\b[a-z0-9-]{2,}\.(com|net|org|io|xyz|ae|gg|ly|me|co|app|link|site|shop)\b)/i;
const PHONE_RE = /(\+?\d[\d\s().-]{7,}\d)/;
const EMAIL_RE = /[^\s@]+@[^\s@]+\.[a-z]{2,}/i;
const HANDLE_RE = /(^|\s)@[a-z0-9._]{3,}/i;
const SNAP_RE = /\b(snap|sc|insta|ig|tiktok|discord)\s*[:\-–]?\s*@?[a-z0-9._]{4,}\b/i;

const LEET = { '0': 'o', '1': 'i', '3': 'e', '4': 'a', '5': 's', '7': 't', '@': 'a', '$': 's', '!': 'i' };
function normalize(s) {
  return s.toLowerCase()
    .replace(/[013457@$!]/g, (c) => LEET[c])
    .replace(/[^a-z\s]/g, ' ')
    .replace(/(.)\1{2,}/g, '$1$1')
    .replace(/\s+/g, ' ')
    .trim();
}
function hasAny(text, list) {
  const t = ' ' + normalize(text) + ' ';
  const raw = ' ' + text.toLowerCase() + ' ';
  return list.find((w) => {
    const re = new RegExp(`(^|[^a-z])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z]|$)`);
    return re.test(t) || re.test(raw);
  });
}

// Fingerprint used to spot the same confession posted twice.
function fingerprint(text) {
  return crypto.createHash('sha256').update(normalize(text)).digest('hex');
}

function looksLikeGibberish(text) {
  const letters = (text.match(/\p{L}/gu) || []).length;
  if (text.length > 20 && letters / text.length < 0.45) return true;       // mostly symbols/numbers
  if (/(.)\1{9,}/u.test(text)) return true;                                  // aaaaaaaaaaa
  if (/\b[bcdfghjklmnpqrstvwxz]{7,}\b/i.test(text)) return true;             // keyboard mash
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length >= 8 && new Set(words).size / words.length < 0.3) return true; // same word spam
  return false;
}

function rules(text, settings) {
  const extra = (settings.extra_banned || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);

  if (text.trim().length < 8) return { verdict: 'block', reason: 'too short', user: 'Write a little more than that.' };
  if (looksLikeGibberish(text)) return { verdict: 'block', reason: 'gibberish/spam', user: "That looks like spam. Try a real confession." };
  if (URL_RE.test(text)) return { verdict: 'block', reason: 'contains a link', user: 'No links allowed on the wall.' };
  const slur = hasAny(text, SLURS);
  if (slur) return { verdict: 'block', reason: `slur: ${slur}`, user: 'Hate speech isn’t allowed here.' };
  const ex = hasAny(text, EXPLICIT);
  if (ex) return { verdict: 'block', reason: `explicit: ${ex}`, user: 'That’s too explicit for the wall.' };
  const banned = hasAny(text, extra);
  if (banned) return { verdict: 'block', reason: `banned word: ${banned}`, user: 'That contains a word that isn’t allowed.' };

  const sh = hasAny(text, SELF_HARM);
  if (sh) return { verdict: 'hold', reason: `self-harm signal: ${sh}`, support: true,
    user: 'Your post is with a moderator. If you’re going through something heavy, please talk to someone you trust or your school counsellor — you matter.' };
  const th = hasAny(text, THREATS);
  if (th) return { verdict: 'hold', reason: `possible threat: ${th}`, user: 'Your post is waiting for a moderator to review it.' };
  if (PHONE_RE.test(text) || EMAIL_RE.test(text) || HANDLE_RE.test(text) || SNAP_RE.test(text))
    return { verdict: 'hold', reason: 'personal info (phone/email/handle)', user: 'No phone numbers, emails or @handles — your post is waiting for review.' };
  return { verdict: 'allow' };
}

const AI_PROMPT = `You moderate "spill.", an anonymous confession wall for high-school students (ages ~13-18).
The wall is for crushes, gossip/"tea", rants and shoutouts. Be PERMISSIVE: casual swearing, drama,
crush confessions that mention first names or initials, confessing things the writer did (cheated on a test, cheated on a partner, lied, skipped class), flirty and mildly spicy (PG-13) romance are ALL fine.

Reply "block" for: spam, ads, gibberish, explicit sexual content, anything sexualising a student, hate speech.
Reply "hold" for: threats or violence, self-harm, a FULL name or unmistakable identification combined with
humiliating claims, sexual rumours, or private info (address, phone, medical, family matters), or a post whose
main goal is to bully a specific person.
Otherwise reply "allow".

Return ONLY JSON: {"verdict":"allow|hold|block","reason":"<max 8 words>"}`;

async function aiCheck(text) {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) return null;
  try {
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      signal: AbortSignal.timeout(8000),
      headers: { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({
        model: process.env.AI_MODEL || 'claude-haiku-5-5',
        max_tokens: 100,
        system: AI_PROMPT,
        messages: [{ role: 'user', content: `Confession:\n"""${text}"""` }],
      }),
    });
    if (!res.ok) throw new Error('AI HTTP ' + res.status);
    const data = await res.json();
    const out = data.content?.[0]?.text || '';
    const json = JSON.parse(out.slice(out.indexOf('{'), out.lastIndexOf('}') + 1));
    if (!['allow', 'hold', 'block'].includes(json.verdict)) return null;
    return json;
  } catch (e) {
    console.error('AI moderation unavailable:', e.message);
    return null; // fail open to local rules only
  }
}

// Free AI check: OpenAI's Moderation endpoint (set OPENAI_API_KEY).
async function openaiCheck(text) {
  const key = process.env.OPENAI_API_KEY;
  if (!key) return null;
  try {
    const res = await fetch('https://api.openai.com/v1/moderations', {
      method: 'POST',
      signal: AbortSignal.timeout(8000),
      headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
      body: JSON.stringify({ model: 'omni-moderation-latest', input: text }),
    });
    if (!res.ok) throw new Error('OpenAI HTTP ' + res.status);
    const r = (await res.json()).results?.[0];
    if (!r) return null;
    const c = r.categories || {}, sc = r.category_scores || {};
    // Never allowed: anything sexual involving minors, clearly sexual content, hate.
    if (c['sexual/minors']) return { verdict: 'block', reason: 'sexual content involving minors' };
    if ((sc.sexual || 0) > 0.6) return { verdict: 'block', reason: 'sexual content' };
    if (c.hate || c['hate/threatening']) return { verdict: 'block', reason: 'hate' };
    // A human should look: threats, violence, self-harm, heavy harassment.
    if (c['self-harm'] || c['self-harm/intent'] || c['self-harm/instructions']) return { verdict: 'hold', reason: 'self-harm', support: true };
    if (c['harassment/threatening'] || c['violence'] || c['violence/graphic']) return { verdict: 'hold', reason: 'threat/violence' };
    if ((sc.harassment || 0) > 0.85) return { verdict: 'hold', reason: 'harassment' };
    return { verdict: 'allow', reason: 'ok' };
  } catch (e) {
    console.error('OpenAI moderation unavailable:', e.message);
    return null;
  }
}

async function moderate(text, settings) {
  const r = rules(text, settings);
  if (r.verdict === 'block') return { status: 'rejected', reason: r.reason, message: r.user };
  if (r.verdict === 'hold') return { status: 'held', reason: r.reason, message: r.user, support: !!r.support };

  const ai = (await openaiCheck(text)) || (await aiCheck(text));
  if (ai?.verdict === 'block') return { status: 'rejected', reason: 'AI: ' + ai.reason, message: 'That one was flagged by the filter.' };
  if (ai?.verdict === 'hold') return { status: 'held', reason: 'AI: ' + ai.reason, support: !!ai.support,
    message: ai.support ? 'Your post is with a moderator. If you’re going through something heavy, please talk to someone you trust or your school counsellor — you matter.' : 'Your post is waiting for a moderator to review it.' };

  if (settings.approval_mode === '1')
    return { status: 'held', reason: 'approval mode on', message: 'Posted! It’ll show up once a moderator approves it.' };
  return { status: 'live', reason: ai ? 'AI: ' + ai.reason : 'rules ok', message: 'Posted. Your confession is live.' };
}

module.exports = { moderate, fingerprint, _rules: rules };
