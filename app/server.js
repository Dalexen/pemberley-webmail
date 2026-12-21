'use strict';
// ============================================================================
// server.js — WebMail's web server (codename Pemberley). It runs two small servers:
//   • port 8080 (WEB_PORT): webmail for people and the admin pages. Keep this
//     on your own network (home Wi-Fi, VPN such as Tailscale); don't publish it.
//   • port 8081 (INGEST_PORT): the mail drop-off for the Cloudflare Worker,
//     reached only through the Cloudflare Tunnel (see lib/ingest.js).
// It also answers /api/auth/check, which lets your other home apps (NetBoot,
// Arcade, Podcasts, Wiki...) sign people in with their WebMail address and
// password, and the WebMail admin password for "admin"; and, when the
// Accounts app is connected (ACCOUNTS_URL), /api/provision/..., through which
// Accounts adds, resets and removes mailboxes (see lib/accounts.js).
// No frameworks: just Node's built-in http module.
// ============================================================================
const http = require('http');                  // Node's web server
const fs = require('fs');                      // reading static files and the Worker code
const path = require('path');                  // file paths
const config = require('./lib/config');        // settings from the environment
const U = require('./lib/util');               // small helpers
const store = require('./lib/store');          // settings file + secrets
const stalwart = require('./lib/stalwart');    // mail server admin
const jmap = require('./lib/jmap');            // mail for signed-in people
const cloudflare = require('./lib/cloudflare'); // Cloudflare setup
const ingest = require('./lib/ingest');        // the drop-off handler
const V = require('./lib/views');              // HTML pages
const domains = require('./lib/domains');      // the main and alias mail domains
const accounts = require('./lib/accounts');    // the optional link to the Accounts app
const crypto = require('crypto');              // remembered sign-ins are saved encrypted

const DOMAIN = config.MAIL_DOMAIN;                            // e.g. mail.example.com
const PUBLIC = path.join(__dirname, 'public');                // folder of static files
// The Worker's source code, uploaded to Cloudflare by "Connect Cloudflare".
const WORKER_CODE = fs.readFileSync(path.join(__dirname, 'worker', 'inbound.js'), 'utf8');
// Addresses nobody may take (they're used for system mail).
const RESERVED = new Set(['admin', 'administrator', 'root', 'postmaster', 'abuse', 'hostmaster', 'webmaster', 'mailer-daemon', 'noreply', 'no-reply']);

// ---------------------------------------------------------------------------
// Sessions: kept in memory. Ordinary ones end after a while without a visit
// (and when the app restarts). "Remember this computer" ones last 30 days and
// survive restarts and updates: each is saved in remembered.json, encrypted
// (AES-256-GCM) with a key made from the id in the person's cookie, and filed
// under a SHA-256 of that id. So the file alone can't be read, and can't be
// turned back into a working cookie.
// ---------------------------------------------------------------------------
const sessions = new Map();                        // session id → { kind, ...data, seen }
const IDLE = { user: 12 * 3600e3, admin: 2 * 3600e3 }; // idle time-out: 12 h for mail, 2 h for admin
const REMEMBER_MS = 30 * 864e5;                    // "Remember this computer": 30 days
const COOKIE = { user: 'pm_sid', admin: 'pm_admin' };  // cookie name for each kind
const SAVED = path.join(config.DATA_DIR, 'remembered.json');
let saved = {};
try { saved = JSON.parse(fs.readFileSync(SAVED, 'utf8')); } catch { saved = {}; }
const h256 = (s) => crypto.createHash('sha256').update(s).digest();
const savedKey = (id) => h256('pm-id|' + id).toString('hex');     // where it's filed
const sealKey = (id) => h256('pm-key|' + id);                      // what opens it
const whoKey = (email) => h256('pm-who|' + String(email || '').toLowerCase()).toString('hex');
function persist() {
  try {
    fs.writeFileSync(SAVED + '.tmp', JSON.stringify(saved), { mode: 0o600 });
    fs.renameSync(SAVED + '.tmp', SAVED);
  } catch (e) { console.error('could not save remembered sign-ins:', e.message); }
}
function seal(id, s) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', sealKey(id), iv);
  const data = Buffer.concat([c.update(JSON.stringify(s), 'utf8'), c.final()]);
  return { kind: s.kind, until: s.until, who: s.email ? whoKey(s.email) : '', iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), data: data.toString('base64') };
}
function unseal(id, e) {
  try {
    const d = crypto.createDecipheriv('aes-256-gcm', sealKey(id), Buffer.from(e.iv, 'base64'));
    d.setAuthTag(Buffer.from(e.tag, 'base64'));
    return JSON.parse(Buffer.concat([d.update(Buffer.from(e.data, 'base64')), d.final()]).toString('utf8'));
  } catch { return null; }
}
const expired = (s, now) => (s.remember ? now > s.until : now - s.seen > IDLE[s.kind]);
function forget(id) { sessions.delete(id); const k = savedKey(id); if (saved[k]) { delete saved[k]; persist(); } }

// The current session of `kind` ('user' or 'admin'), or null.
function getSession(req, kind) {
  const id = U.parseCookies(req.headers.cookie)[COOKIE[kind]]; // session id from the cookie
  if (!id) return null;
  let s = sessions.get(id);
  if (!s && saved[savedKey(id)]) { s = unseal(id, saved[savedKey(id)]); if (s) sessions.set(id, s); } // remembered, after a restart
  if (!s || s.kind !== kind) return null;                       // unknown or wrong kind
  if (expired(s, Date.now())) { forget(id); return null; }      // timed out
  s.seen = Date.now();                                          // still active: refresh
  return s;
}
// Start a session; returns the Set-Cookie value. HttpOnly = scripts can't read it;
// SameSite=Strict = other sites can't make the browser send it. Remembered: the
// browser keeps the cookie for 30 days (otherwise until it closes).
function startSession(kind, data, remember = false) {
  const id = U.randomToken(32);
  const now = Date.now();
  const s = { kind, ...data, seen: now, ...(remember ? { remember: true, until: now + REMEMBER_MS } : {}) };
  sessions.set(id, s);
  if (remember) { saved[savedKey(id)] = seal(id, s); persist(); }
  return `${COOKIE[kind]}=${id}; Path=/; HttpOnly; SameSite=Strict${remember ? `; Max-Age=${REMEMBER_MS / 1000}` : ''}`;
}
// End a session; returns a Set-Cookie value that deletes the cookie.
function endSession(req, kind) {
  const id = U.parseCookies(req.headers.cookie)[COOKIE[kind]];
  if (id) forget(id);
  return `${COOKIE[kind]}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`;
}
// End every session belonging to an address (after a reset or removal).
function endSessionsFor(email) {
  for (const [id, s] of sessions) if (s.kind === 'user' && s.email === email) sessions.delete(id);
  const who = whoKey(email);
  let changed = false;
  for (const [k, e] of Object.entries(saved)) if (e.who === who) { delete saved[k]; changed = true; }
  if (changed) persist();
}
// Every 10 minutes, forget sessions that timed out.
setInterval(() => {
  const now = Date.now();
  for (const [id, s] of sessions) if (expired(s, now)) sessions.delete(id);
  let changed = false;
  for (const [k, e] of Object.entries(saved)) if (now > e.until) { delete saved[k]; changed = true; }
  if (changed) persist();
}, 10 * 60e3).unref();

// Over-the-air updates: the Updates page for the administrator (/admin/updates).
const updates = require('./lib/updates').create({ repo: 'Dalexen/pemberley-webmail', appName: 'WebMail', dataDir: config.DATA_DIR, base: '/admin/updates' });
const updateMsgs = new WeakMap();

// ---------------------------------------------------------------------------
// CSRF protection ("double submit"): a random token in a cookie must match the
// one sent with each form or API request. Other websites can't read our cookie,
// so they can't forge a matching request.
// ---------------------------------------------------------------------------
function csrfFor(req, res) {
  let t = U.parseCookies(req.headers.cookie).pm_csrf; // existing token
  if (!t) {
    t = U.randomToken(18);                            // new visitor: make one
    res.setHeader('Set-Cookie', `pm_csrf=${t}; Path=/; SameSite=Strict`);
  }
  return t;
}
// True if `value` matches the cookie's token.
function csrfOk(req, value) {
  const t = U.parseCookies(req.headers.cookie).pm_csrf;
  return Boolean(t && value && U.safeEqual(t, value));
}
// Add cookies to the response without losing ones already set.
function withCookies(res, ...cookies) {
  const prev = res.getHeader('Set-Cookie');
  res.setHeader('Set-Cookie', [...(prev ? [].concat(prev) : []), ...cookies]);
}

// ---------------------------------------------------------------------------
// Static files (CSS, scripts, icon).
// ---------------------------------------------------------------------------
const STATIC = new Set(['/classic.css', '/style.css', '/icons.js', '/dialog.js', '/app.js', '/admin.js', '/auth.js', '/icon.svg']); // the only files served
const TYPES = { '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml' };
function serveStatic(res, pathname) {
  const file = path.join(PUBLIC, pathname.slice(1)); // names come from the fixed list above
  // no-cache: the browser re-checks each time, so updates show up right away.
  U.send(res, 200, fs.readFileSync(file), { 'Content-Type': TYPES[path.extname(file)], 'Cache-Control': 'no-cache' });
}

// ---------------------------------------------------------------------------
// Small helpers.
// ---------------------------------------------------------------------------
// "jane" → "jane@mail.example.com"; lower-case everything.
function normalizeEmail(s) {
  s = String(s || '').trim().toLowerCase();
  if (s && !s.includes('@')) s += '@' + DOMAIN;
  return s;
}
// "jane@mail.example.com" → "jane"
function localPart(email) { return email.split('@')[0]; }
// What someone typed to sign in → { email } of their account, or { error }.
// Takes a user name ("jane"), their own address, or one of their aliases;
// an address on any other domain (often a typo) gets a clear message.
async function signInAddress(typed) {
  const email = normalizeEmail(typed);
  const domain = domains.of(email);
  if (domain === DOMAIN) return { email };
  const hint = `Use your user name (like ${localPart(email) || 'jane'}) or your @${DOMAIN} address.`;
  if (!domains.isOurs(email)) return { error: `${email} isn't an address on this mail server. ${hint}` };
  // An alias: sign in to the account it belongs to.
  const owner = (await stalwart.listUsers()).find((u) => u.aliases.includes(email));
  return owner ? { email: owner.email.toLowerCase() } : { error: `${email} isn't anyone's address yet. ${hint}` };
}
// The mail server's record for an address, or null.
async function userRecord(email) {
  return (await stalwart.listUsers()).find((u) => u.email.toLowerCase() === email.toLowerCase()) || null;
}
// Only allow redirects to our own pages after sign-in (never to another site).
function safeNext(next) {
  return next && next.startsWith('/') && !next.startsWith('//') ? next : '/';
}
// A person's alias list from the settings file: [{ address, inbox, createdAt }].
function aliasesOf(name) {
  return ((store.load().users[name] || {}).aliases || []).slice();
}
// Every address a signed-in person may send from: their own, then their aliases.
function addressesOf(s) {
  return [s.email, ...aliasesOf(localPart(s.email)).map((a) => a.address)];
}
// The alias inboxes a person should have, as a stable text ("" = none). When it
// differs from what was last installed (filterVersion), the filing rule is redone.
function filterKey(name) {
  return aliasesOf(name).filter((a) => a.inbox).map((a) => a.address).sort().join(',');
}
// Install the alias-inbox filing rule with a person's own session if it's out of date.
async function syncFilters(s) {
  const name = localPart(s.email);
  const want = filterKey(name);
  const before = (store.load().users[name] || {}).filterVersion || '';
  if (want === before) return; // up to date
  // Addresses whose own inbox went away (alias removed, or "Own inbox" turned
  // off): their folders are removed if empty.
  const wanted = want ? want.split(',') : [];
  const dropped = before ? before.split(',').filter((a) => !wanted.includes(a)) : [];
  await jmap.syncAliasInboxes(s, wanted, dropped);
  store.update((x) => { if (x.users[name]) x.users[name].filterVersion = want; });
}
// Check a new alias. Returns { address } or { error }.
async function checkNewAlias(name, local, domain) {
  local = String(local || '').trim().toLowerCase();
  domain = String(domain || '').trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9._+-]{0,40}$/.test(local) || /\.\.|\.$/.test(local)) return { error: 'Use lowercase letters, numbers, dots, dashes, plus signs or underscores before the @.' };
  if (RESERVED.has(local)) return { error: `"${local}" is reserved. Pick another.` };
  if (!domains.all().includes(domain)) return { error: `${domain || 'That domain'} isn't one of this server's domains.` };
  const address = `${local}@${domain}`;
  if (aliasesOf(name).length >= config.MAX_ALIASES) return { error: `Each person can have up to ${config.MAX_ALIASES} extra addresses.` };
  if ((await stalwart.addressesInUse()).has(address)) return { error: `${address} is already taken.` };
  return { address };
}
// Add or remove one alias of `name` (on the mail server, in the settings file
// and in Cloudflare). Returns a note about the Cloudflare part ('' if fine).
async function changeAlias(name, { add, remove, inbox }) {
  const u = (await stalwart.listUsers()).find((x) => x.name === name);
  if (!u) throw new Error('That person no longer exists.');
  const list = aliasesOf(name);
  let next = list.map((a) => a.address);
  if (add) next.push(add);
  if (remove) next = next.filter((a) => a !== remove);
  await stalwart.setAliases(u.id, next);                       // the mail server delivers them
  store.update((x) => {
    const meta = x.users[name] || (x.users[name] = { displayName: u.displayName, aliases: [] });
    meta.aliases = (meta.aliases || []).filter((a) => a.address !== remove);
    if (add) meta.aliases.push({ address: add, inbox: Boolean(inbox), createdAt: new Date().toISOString() });
  });
  let warn = '';
  if (cloudflare.configured()) {                               // Cloudflare routes mail for them
    try {
      if (add) await cloudflare.ensureRule(add);
      if (remove) await cloudflare.removeRule(remove);
    } catch (e) { warn = ' The Cloudflare routing rule could not be changed: ' + e.message; }
  }
  return warn;
}
// Turn a person's separate inbox for one alias on or off (settings only; the
// filing rule follows at their next visit, see syncFilters).
function setAliasInbox(name, address, on) {
  store.update((x) => {
    const a = ((x.users[name] || {}).aliases || []).find((y) => y.address === address);
    if (a) a.inbox = Boolean(on);
  });
}
// Try to update a person's filing rule straight away, from the admin side, by
// signing in to their mailbox as the mail server's administrator ("name%admin").
// If the mail server doesn't allow that, it happens when they next open WebMail.
async function syncFiltersAsAdmin(name) {
  // The mail server may know the person by account name or by address; try both.
  for (const login of [`${name}%admin`, `${name}@${DOMAIN}%admin`]) {
    try {
      const sess = await jmap.login(login, stalwart.adminPassword());
      if (!sess) continue;
      sess.email = `${name}@${DOMAIN}`;
      await syncFilters(sess);
      return true;
    } catch (e) { console.error('admin filing-rule update failed', e.message); }
  }
  return false;
}

// An expiry date OTP_DAYS from now, without milliseconds (the mail server's format).
function otpExpiry() {
  return new Date(Date.now() + config.OTP_DAYS * 864e5).toISOString().replace(/\.\d+Z$/, 'Z');
}

// ---------------------------------------------------------------------------
// Sign in / choose password.
// ---------------------------------------------------------------------------
async function handleLogin(req, res) {
  if (req.method === 'GET') {
    if (getSession(req, 'user')) return U.redirect(res, '/'); // already signed in
    return U.html(res, V.loginPage({ csrf: csrfFor(req, res), next: new URL(req.url, 'http://x').searchParams.get('next') || '' }));
  }
  const f = await U.readForm(req);   // the submitted form
  const csrf = csrfFor(req, res);
  // Show the form again with an error (and the email they typed).
  const again = (error, status, email) => U.html(res, V.loginPage({ csrf, error, email }), status);
  if (!csrfOk(req, f.csrf)) return again('Your session timed out. Please try again.', 400, f.email);
  let found;
  try { found = await signInAddress(f.email); } catch {
    return again('The mail server is not responding. Try again in a minute.', 503, f.email);
  }
  if (found.error) return again(found.error, 401, f.email);
  const email = found.email;
  if (accounts.blocked(localPart(email))) return again('Your account is turned off for WebMail. Ask your administrator.', 403, f.email);
  const key = U.clientIp(req) + '|' + email; // rate-limit per address and device
  if (U.rateLimited(key)) return again('Too many attempts. Wait a few minutes and try again.', 429, email);
  let sess;
  try { sess = await jmap.login(email, f.password || ''); } catch {
    return again('The mail server is not responding. Try again in a minute.', 503, email);
  }
  if (!sess) {
    U.noteFailure(key);
    return again(`That email or password isn't right. One-time passwords expire after ${config.OTP_DAYS} days; ask your administrator for a new one if yours has.`, 401, email);
  }
  const rec = await userRecord(email).catch(() => null);  // for the display name and id
  const meta = store.load().users[localPart(email)] || {}; // does a one-time password still need replacing?
  withCookies(res, startSession('user', {
    ...sess,
    displayName: (rec && rec.displayName) || meta.displayName || localPart(email),
    userId: rec && rec.id,
    mustChange: Boolean(meta.mustChange),
  }, f.remember === '1' && !meta.mustChange));
  // Alias inboxes changed since they were last here? Update their filing rule.
  if (!meta.mustChange) syncFilters({ ...sess }).catch((e) => console.error('filing rule update failed', e.message));
  // One-time password? Go straight to "choose your password".
  return U.redirect(res, meta.mustChange ? '/change-password' : safeNext(f.next));
}

async function handleChangePassword(req, res) {
  const s = getSession(req, 'user');
  if (!s) return U.redirect(res, '/login');
  const csrf = csrfFor(req, res);
  if (req.method === 'GET') return U.html(res, V.changePasswordPage({ csrf, forced: s.mustChange, email: s.email }));
  const f = await U.readForm(req);
  const again = (error) => U.html(res, V.changePasswordPage({ csrf, forced: s.mustChange, email: s.email, error }), 400);
  if (!csrfOk(req, f.csrf)) return again('Your session timed out. Please try again.');
  // After a one-time password we already know the current password; otherwise they type it.
  const current = s.mustChange ? s.password : (f.current || '');
  if (f.password !== f.confirm) return again("Those passwords don't match.");
  const problem = U.passwordProblem(f.password);
  if (problem) return again(problem);
  if (f.password === current) return again('Choose a password different from the current one.');
  try {
    await jmap.changePassword(s, current, f.password);
  } catch (e) {
    return again(s.mustChange ? 'Could not save the password. ' + e.message : 'Your current password is not right.');
  }
  // Their own password never expires: remove the one-time password's expiry date.
  try {
    if (!s.userId) s.userId = (await userRecord(s.email)).id;
    await stalwart.clearPasswordExpiry(s.userId);
  } catch (e) {
    console.error('clear expiry failed', e.message);
  }
  store.update((st) => {
    const name = localPart(s.email);
    st.users[name] = { ...(st.users[name] || {}), mustChange: false, otpExpires: null };
  });
  store.event(`${s.email} set a new password`);
  // Every other home app takes the new password at once (through Accounts, if connected).
  accounts.passwordChanged(localPart(s.email), f.password).catch(() => {});
  // Sign in again with the new password so later requests use it.
  Object.assign(s, await jmap.login(s.email, f.password), { mustChange: false });
  return U.redirect(res, '/');
}

// ---------------------------------------------------------------------------
// The webmail API used by public/app.js (JSON in, JSON out).
// ---------------------------------------------------------------------------
// Inline images ("cid:" references) in an HTML message, keyed by content id.
function cidMap(email) {
  const m = {};
  for (const a of email.attachments || []) if (a.cid) m[a.cid.replace(/^<|>$/g, '')] = a;
  return m;
}
// Does the HTML load pictures from the internet? (Those can track when you open mail.)
function hasRemoteImages(htmlText) {
  return /<img\b[^>]*\bsrc\s*=\s*["']?\s*(https?:)?\/\//i.test(htmlText) || /url\(\s*["']?\s*https?:/i.test(htmlText);
}
// Plain text → HTML, with web addresses made clickable.
function linkify(t) {
  return U.esc(t).replace(/\bhttps?:\/\/[^\s<>"']+/g, (u) => `<a href="${u}">${u}</a>`);
}

// Build the document shown inside the reading pane's frame.
async function renderBody(s, email) {
  const values = email.bodyValues || {};
  let body;
  const htmlParts = (email.htmlBody || []).filter((p) => p.type === 'text/html' && values[p.partId]);
  if (htmlParts.length) {
    body = htmlParts.map((p) => values[p.partId].value).join('\n');
    // Embed inline images as data: URLs (up to 4 MB in total), so no outside requests are needed.
    const cids = cidMap(email);
    let budget = 4 * 1024 * 1024;
    const refs = [...new Set([...body.matchAll(/cid:([^"'\s)>]+)/gi)].map((m) => m[1]))];
    for (const ref of refs) {
      const a = cids[ref];
      if (!a || a.size > budget) continue;
      try {
        const buf = await jmap.download(s, a.blobId, a.name || 'image', a.type);
        budget -= buf.length;
        body = body.split('cid:' + ref).join(`data:${a.type || 'image/png'};base64,${buf.toString('base64')}`);
      } catch { /* leave the image broken */ }
    }
  } else {
    // Plain-text message.
    const text = (email.textBody || []).map((p) => (values[p.partId] || {}).value || '').join('\n');
    body = `<div class="pm-text">${linkify(text)}</div>`;
  }
  // <base target="_blank">: links open in a new tab, never inside the frame.
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><base target="_blank">
<style>
html,body{margin:0;padding:0}
body{font-family:"Segoe UI",Tahoma,Verdana,Arial,sans-serif;font-size:13px;line-height:1.45;color:#1e2b3c;padding:4px 10px 24px;word-wrap:break-word;overflow-wrap:anywhere}
img{max-width:100%;height:auto}
.pm-text{white-space:pre-wrap}
blockquote{margin:0 0 0 .6em;padding-left:.8em;border-left:2px solid #9fbbe0;color:#4b5b6e}
a{color:#0e5cb5}
</style></head><body>${body}</body></html>`;
}

// The message frame's own security policy: no scripts at all, pictures only if
// allowed, and a sandbox so the message can't touch the webmail page.
function bodyCsp(allowImages) {
  return `default-src 'none'; img-src data:${allowImages ? ' https: http:' : ''}; style-src 'unsafe-inline'; font-src data:; sandbox allow-popups allow-popups-to-escape-sandbox`;
}

// Handle /api/... for a signed-in person `s`.
async function api(req, res, s, pathname, q) {
  // Every change must carry the CSRF token in the X-CSRF header.
  if (req.method !== 'GET' && !csrfOk(req, req.headers['x-csrf'])) return U.json(res, { error: 'Session expired, reload the page.' }, 403);
  // Nothing works until a one-time password has been replaced.
  if (s.mustChange) return U.json(res, { error: 'Choose a password first.', redirect: '/change-password' }, 403);

  // Folders with counts (first making sure alias inbox folders are set up).
  if (pathname === '/api/mailboxes') {
    await syncFilters(s).catch((e) => console.error('filing rule update failed', e.message));
    return U.json(res, { mailboxes: await jmap.mailboxes(s) });
  }

  // Who's signed in, their addresses (with signatures) and the domains for new aliases.
  if (pathname === '/api/me' && req.method === 'GET') {
    const ids = await jmap.identities(s).catch(() => []);
    const sig = (addr) => ((ids.find((i) => i.email.toLowerCase() === addr) || {}).textSignature || '');
    const name = localPart(s.email);
    return U.json(res, {
      email: s.email, displayName: s.displayName,
      addresses: [{ address: s.email, main: true, inbox: false, signature: sig(s.email) },
        ...aliasesOf(name).map((a) => ({ address: a.address, main: false, inbox: a.inbox, signature: sig(a.address) }))],
      domains: domains.all(), maxAliases: config.MAX_ALIASES,
    });
  }

  // Save the signature for one of their addresses.
  if (pathname === '/api/signature' && req.method === 'POST') {
    const b = await U.readJson(req, 64 * 1024);
    const address = String(b.address || '').toLowerCase();
    if (!addressesOf(s).includes(address)) return U.json(res, { error: "That isn't one of your addresses." }, 400);
    const text = String(b.text || '').replace(/\r\n?/g, '\n').slice(0, 4000);
    await jmap.setSignature(s, s.displayName, address, text);
    return U.json(res, { ok: true });
  }

  // Add or remove one of their own alias addresses, or switch its separate inbox.
  if (pathname === '/api/aliases' && req.method === 'POST') {
    const b = await U.readJson(req, 16 * 1024);
    const name = localPart(s.email);
    const mine = aliasesOf(name).map((a) => a.address);
    let warn = '';
    if (b.action === 'add') {
      const c = await checkNewAlias(name, b.local, b.domain);
      if (c.error) return U.json(res, { error: c.error }, 400);
      warn = await changeAlias(name, { add: c.address, inbox: b.inbox });
      store.event(`${s.email} added the address ${c.address}`);
    } else if (b.action === 'remove' && mine.includes(String(b.address))) {
      warn = await changeAlias(name, { remove: String(b.address) });
      store.event(`${s.email} removed the address ${b.address}`);
    } else if (b.action === 'inbox' && mine.includes(String(b.address))) {
      setAliasInbox(name, String(b.address), b.inbox);
    } else return U.json(res, { error: 'Unknown change' }, 400);
    await syncFilters(s);
    return U.json(res, { ok: true, warning: warn.trim() || null });
  }

  // A page of the message list.
  if (pathname === '/api/messages') {
    const view = q.get('view'); // "unread" or "flagged" quick views
    return U.json(res, await jmap.listEmails(s, {
      mailboxId: view ? null : q.get('mailbox'),
      search: q.get('q') || null,
      unreadOnly: view === 'unread',
      flaggedOnly: view === 'flagged',
      position: Number(q.get('pos') || 0),
      limit: 50,
    }));
  }

  // One message's details (the body itself is loaded separately into the frame).
  let m = pathname.match(/^\/api\/message\/([A-Za-z0-9_-]+)$/);
  if (m && req.method === 'GET') {
    const email = await jmap.getEmail(s, m[1]);
    if (!email) return U.json(res, { error: 'Message not found' }, 404);
    // Opening a message marks it as read.
    if (!email.keywords || !email.keywords.$seen) await jmap.setKeywords(s, [email.id], { $seen: true }).catch(() => {});
    const htmlText = (email.htmlBody || []).map((p) => (email.bodyValues[p.partId] || {}).value || '').join('');
    const textBody = (email.textBody || []).map((p) => (email.bodyValues[p.partId] || {}).value || '').join('\n');
    // Attachments, minus the inline images already shown in the body.
    const atts = (email.attachments || []).filter((a) => !(a.cid && htmlText.includes('cid:' + a.cid.replace(/^<|>$/g, ''))));
    delete email.bodyValues; // don't send bodies twice
    return U.json(res, { ...email, attachments: atts, textForReply: textBody, remoteImages: hasRemoteImages(htmlText) });
  }

  // The message body document for the reading pane's frame.
  m = pathname.match(/^\/api\/message\/([A-Za-z0-9_-]+)\/body$/);
  if (m && req.method === 'GET') {
    const email = await jmap.getEmail(s, m[1]);
    if (!email) return U.send(res, 404, 'Not found');
    const allow = q.get('images') === '1'; // "Show pictures" was clicked
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'SAMEORIGIN', 'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': bodyCsp(allow),
    });
    return res.end(await renderBody(s, email));
  }

  // Toolbar actions on one or more messages.
  if (pathname === '/api/action' && req.method === 'POST') {
    const b = await U.readJson(req);
    const ids = (b.ids || []).filter((x) => /^[A-Za-z0-9_-]+$/.test(x)); // only well-formed ids
    if (!ids.length) return U.json(res, { error: 'Nothing selected' }, 400);
    const roles = await jmap.roleMap(s); // ids of Inbox, Junk, Deleted, ...
    switch (b.action) {
      case 'read': await jmap.setKeywords(s, ids, { $seen: true }); break;
      case 'unread': await jmap.setKeywords(s, ids, { $seen: false }); break;
      case 'flag': await jmap.setKeywords(s, ids, { $flagged: true }); break;
      case 'unflag': await jmap.setKeywords(s, ids, { $flagged: false }); break;
      case 'delete':
        // Deleting from Deleted Items removes for good; anywhere else moves to Deleted Items.
        if (b.fromMailbox && b.fromMailbox === roles.trash) await jmap.destroy(s, ids);
        else await jmap.moveTo(s, ids, roles.trash);
        break;
      // $junk / $notjunk also train the mail server's spam filter.
      case 'junk': await jmap.moveTo(s, ids, roles.junk, { $junk: true, $notjunk: false }); break;
      case 'notjunk': await jmap.moveTo(s, ids, roles.inbox, { $junk: false, $notjunk: true }); break;
      case 'archive': await jmap.moveTo(s, ids, roles.archive || roles.inbox); break;
      case 'move': await jmap.moveTo(s, ids, b.mailboxId); break;
      default: return U.json(res, { error: 'Unknown action' }, 400);
    }
    return U.json(res, { ok: true });
  }

  // "Empty folder" (only Deleted Items and Junk).
  if (pathname === '/api/empty' && req.method === 'POST') {
    const b = await U.readJson(req);
    const roles = await jmap.roleMap(s);
    if (![roles.trash, roles.junk].includes(b.mailboxId)) return U.json(res, { error: 'Only Deleted Items and Junk can be emptied' }, 400);
    return U.json(res, { deleted: await jmap.emptyMailbox(s, b.mailboxId) });
  }

  // Send a message (from their own address or one of their aliases).
  if (pathname === '/api/send' && req.method === 'POST') {
    const msg = await U.readJson(req);
    msg.from = String(msg.from || s.email).toLowerCase();
    if (!addressesOf(s).includes(msg.from)) return U.json(res, { error: "You can only send from your own addresses." }, 400);
    await jmap.sendEmail(s, msg, s.displayName);
    return U.json(res, { ok: true });
  }
  // Save a draft.
  if (pathname === '/api/draft' && req.method === 'POST') {
    const msg = await U.readJson(req);
    msg.from = String(msg.from || s.email).toLowerCase();
    if (!addressesOf(s).includes(msg.from)) msg.from = s.email;
    return U.json(res, { id: await jmap.saveDraft(s, msg, s.displayName) });
  }
  // Upload an attachment (raw file in the body, name in a header).
  if (pathname === '/api/upload' && req.method === 'POST') {
    const buf = await U.readBody(req, 25 * 1024 * 1024);
    const type = req.headers['content-type'] || 'application/octet-stream';
    const up = await jmap.upload(s, buf, type);
    return U.json(res, { blobId: up.blobId, size: up.size, type, name: decodeURIComponent(req.headers['x-filename'] || 'file') });
  }
  // Download an attachment. Always as a download (never displayed), so it can't run as a page.
  m = pathname.match(/^\/api\/blob\/([A-Za-z0-9_-]+)$/);
  if (m && req.method === 'GET') {
    const name = (q.get('name') || 'attachment').replace(/[\r\n"]/g, '');
    const buf = await jmap.download(s, m[1], name, q.get('type'));
    res.writeHead(200, {
      'Content-Type': 'application/octet-stream', 'Content-Length': buf.length, 'X-Content-Type-Options': 'nosniff',
      'Content-Disposition': `attachment; filename="${name.replace(/[^\x20-\x7e]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(name)}`,
    });
    return res.end(buf);
  }
  return U.json(res, { error: 'Not found' }, 404);
}

// ---------------------------------------------------------------------------
// DNS records the mail domain needs (SPF, DKIM, DMARC). Only for MAIL_DOMAIN.
// ---------------------------------------------------------------------------
// Known sending services → the SPF "include" they ask for.
const RELAY_SPF = {
  'smtp-relay.brevo.com': 'spf.brevo.com', 'smtp-relay.sendinblue.com': 'spf.brevo.com',
  'smtp.mailgun.org': 'mailgun.org', 'smtp.sendgrid.net': 'sendgrid.net', 'mail.smtp2go.com': 'spf.smtp2go.com',
};
async function dnsRecords(st) {
  const out = [];
  const include = RELAY_SPF[(st.settings.relay.host || '').toLowerCase()];
  for (const d of domains.all()) {
    // SPF: which servers may send for the domain (Cloudflare forwarding + the sending service).
    out.push({ domain: d, type: 'TXT', kind: 'SPF', fqdn: d, value: `v=spf1 include:_spf.mx.cloudflare.net${include ? ' include:' + include : ''} ~all`,
      note: 'SPF. Cloudflare adds one when Email Routing is turned on; WebMail updates that one rather than adding a second.' });
    // DKIM: the public half of the signing key the mail server uses for this domain.
    try {
      const pub = await stalwart.dkimPublicKey(d);
      if (pub) out.push({ domain: d, type: 'TXT', kind: 'DKIM', fqdn: `${stalwart.DKIM_SELECTOR}._domainkey.${d}`, value: `v=DKIM1; k=rsa; p=${pub}`, note: 'DKIM. Proves mail from this server is really yours.' });
    } catch (e) { console.error('dkim lookup failed', d, e.message); }
    // DMARC: what receivers should do with mail that fails SPF and DKIM. Starts as "report only".
    out.push({ domain: d, type: 'TXT', kind: 'DMARC', fqdn: `_dmarc.${d}`, value: 'v=DMARC1; p=none; adkim=r; aspf=r', note: 'DMARC. Starts in watch-only mode; once sending works you can change p=none to p=quarantine.' });
  }
  return out;
}
// Every address that should receive mail: each person's own and their aliases.
async function allAddresses() {
  const out = [];
  for (const u of await stalwart.listUsers()) out.push(u.email.toLowerCase(), ...u.aliases);
  return out;
}

// ---------------------------------------------------------------------------
// Admin pages.
// ---------------------------------------------------------------------------
// Read and clear the one-time message shown after a redirect.
function takeFlash(s) {
  const f = s && s.flash;
  if (s) s.flash = null;
  return f || {};
}

async function admin(req, res, pathname) {
  const st = store.load();
  const csrf = csrfFor(req, res);

  // First visit: no admin password yet → the setup page.
  if (!st.admin) {
    if (pathname !== '/admin/setup' || req.method !== 'POST') return U.html(res, V.adminSetupPage({ csrf }));
    const f = await U.readForm(req);
    if (!csrfOk(req, f.csrf)) return U.html(res, V.adminSetupPage({ csrf, error: 'Session timed out, try again.' }), 400);
    if (f.password !== f.confirm) return U.html(res, V.adminSetupPage({ csrf, error: "Those passwords don't match." }), 400);
    const p = U.passwordProblem(f.password);
    if (p) return U.html(res, V.adminSetupPage({ csrf, error: p }), 400);
    store.update((x) => { x.admin = U.scryptHash(f.password); }); // only a hash is stored
    store.event('Admin password created');
    withCookies(res, startSession('admin', {}));
    return U.redirect(res, '/admin/users');
  }

  // Admin sign-in form.
  const s = getSession(req, 'admin');
  if (pathname === '/admin/login' && req.method === 'POST') {
    const f = await U.readForm(req);
    const key = 'admin|' + U.clientIp(req);
    if (!csrfOk(req, f.csrf)) return U.html(res, V.adminLoginPage({ csrf, error: 'Session timed out, try again.' }), 400);
    if (U.rateLimited(key, 6)) return U.html(res, V.adminLoginPage({ csrf, error: 'Too many attempts. Wait a few minutes.' }), 429);
    if (!U.scryptVerify(f.password || '', st.admin)) {
      U.noteFailure(key);
      return U.html(res, V.adminLoginPage({ csrf, error: "That password isn't right." }), 401);
    }
    withCookies(res, startSession('admin', {}, f.remember === '1'));
    return U.redirect(res, '/admin/users');
  }
  if (!s) return U.html(res, V.adminLoginPage({ csrf })); // not signed in

  // Every admin form post must carry the CSRF token.
  let form = null;
  if (req.method === 'POST') {
    form = await U.readForm(req);
    if (!csrfOk(req, form.csrf)) { s.flash = { msg: 'Your session timed out. Try that again.', kind: 'error' }; return U.redirect(res, '/admin/users'); }
  }

  // Sign out.
  if (pathname === '/admin/logout' && req.method === 'POST') {
    withCookies(res, endSession(req, 'admin'));
    return U.redirect(res, '/admin');
  }

  // The People page.
  if (pathname === '/admin' || pathname === '/admin/' || (pathname === '/admin/users' && req.method === 'GET')) {
    const fl = takeFlash(s);
    let users = [];
    let err = null;
    try { users = await stalwart.listUsers(); } catch (e) { err = 'Could not reach the mail server: ' + e.message; }
    return U.html(res, V.adminUsersPage({
      csrf, users, meta: st.users, domains: domains.all(), flashMsg: err || fl.msg, flashKind: err ? 'error' : fl.kind, otp: fl.otp, cfReady: cloudflare.configured(),
    }));
  }

  // Add a person.
  if (pathname === '/admin/users' && req.method === 'POST') {
    const username = String(form.username || '').trim().toLowerCase();
    const displayName = String(form.displayName || '').trim().slice(0, 80);
    const fail = (msg) => { s.flash = { msg, kind: 'error' }; return U.redirect(res, '/admin/users'); };
    if (!/^[a-z0-9][a-z0-9._-]{0,40}$/.test(username)) return fail('Use lowercase letters, numbers, dots, dashes or underscores for the address.');
    if (RESERVED.has(username)) return fail(`"${username}" is reserved. Pick another address.`);
    if (!displayName) return fail("Enter the person's name.");
    if ((await stalwart.addressesInUse().catch(() => new Set())).has(`${username}@${DOMAIN}`)) return fail(`${username}@${DOMAIN} is already someone's extra address.`);
    const otp = form.mode !== 'set';  // one-time password (default) or set now
    let password = form.password || '';
    let expires = null;
    if (otp) {
      password = U.oneTimePassword();   // e.g. maple-harbor-river-4821
      expires = otpExpiry();            // stops working after OTP_DAYS
    } else {
      const p = U.passwordProblem(password);
      if (p) return fail(p);
    }
    try {
      await stalwart.createUser({ name: username, displayName, password, expiresAt: expires });
    } catch (e) {
      return fail('Could not add that person: ' + e.message);
    }
    const email = `${username}@${DOMAIN}`;
    store.update((x) => { x.users[username] = { displayName, mustChange: otp, otpExpires: expires, createdAt: new Date().toISOString(), aliases: [] }; });
    store.event(`Added ${email}${otp ? ' with a one-time password' : ''}`);
    if (!otp) accounts.passwordChanged(username, password).catch(() => {});
    let note = `${displayName} (${email}) was added.`;
    let kind = 'ok';
    // Route their mail from Cloudflare, if Cloudflare is connected.
    if (cloudflare.configured()) {
      try { await cloudflare.ensureRule(email); note += ' Cloudflare routing rule added.'; } catch (e) { note += ' But the Cloudflare routing rule could not be added: ' + e.message; kind = 'warn'; }
    }
    // The one-time password is shown once, on the next page.
    s.flash = { msg: note, kind, otp: otp ? { email, displayName, password, expires } : null };
    return U.redirect(res, '/admin/users');
  }

  // Reset password / remove a person.
  const m = pathname.match(/^\/admin\/users\/([A-Za-z0-9_-]+)\/(reset|delete)$/);
  if (m && req.method === 'POST') {
    const u = (await stalwart.listUsers()).find((x) => x.id === m[1]);
    if (!u) { s.flash = { msg: 'That person no longer exists.', kind: 'error' }; return U.redirect(res, '/admin/users'); }
    if (m[2] === 'reset') {
      const password = U.oneTimePassword();
      const expires = otpExpiry();
      await stalwart.setPassword(u.id, password, expires);
      store.update((x) => { x.users[u.name] = { ...(x.users[u.name] || { displayName: u.displayName }), mustChange: true, otpExpires: expires }; });
      endSessionsFor(u.email); // sign them out everywhere
      store.event(`Reset the password for ${u.email}`);
      s.flash = { msg: `New one-time password made for ${u.displayName}.`, kind: 'ok', otp: { email: u.email, displayName: u.displayName, password, expires } };
    } else {
      s.flash = await removeMailbox(u);
    }
    return U.redirect(res, '/admin/users');
  }

  // A person's extra addresses: add, remove, or switch a separate inbox on/off.
  const am = pathname.match(/^\/admin\/users\/([a-z0-9._-]+)\/aliases$/);
  if (am && req.method === 'POST') {
    const name = am[1];
    const back = (msg, kind) => { s.flash = { msg, kind }; return U.redirect(res, '/admin/users#u-' + encodeURIComponent(name)); };
    const mine = aliasesOf(name).map((a) => a.address);
    try {
      let msg;
      if (form.action === 'add') {
        const c = await checkNewAlias(name, form.local, form.domain);
        if (c.error) return back(c.error, 'error');
        const warn = await changeAlias(name, { add: c.address, inbox: form.inbox === 'on' });
        store.event(`Added the address ${c.address} for ${name}`);
        msg = `${c.address} now delivers to ${name}.` + warn;
      } else if (form.action === 'remove' && mine.includes(form.address)) {
        const warn = await changeAlias(name, { remove: form.address });
        store.event(`Removed the address ${form.address} from ${name}`);
        msg = `${form.address} was removed.` + warn;
      } else if (form.action === 'inbox' && mine.includes(form.address)) {
        setAliasInbox(name, form.address, form.inbox === 'on');
        msg = `Mail to ${form.address} now goes to ${form.inbox === 'on' ? 'its own inbox' : 'the main Inbox'}.`;
      } else return back('Unknown change.', 'error');
      // Apply the filing rule now if possible; otherwise at their next visit.
      if (filterKey(name) !== ((store.load().users[name] || {}).filterVersion || '') && !(await syncFiltersAsAdmin(name))) {
        msg += ' Separate inboxes update the next time they open WebMail.';
      }
      return back(msg, /could not/.test(msg) ? 'warn' : 'ok');
    } catch (e) { return back('Could not change that: ' + e.message, 'error'); }
  }

  // The Domains page: the main domain plus extra domains for aliases.
  if (pathname === '/admin/domains') {
    if (req.method === 'POST') {
      const d = String(form.domain || '').trim().toLowerCase().replace(/\.$/, '');
      const back = (msg, kind) => { s.flash = { msg, kind }; return U.redirect(res, '/admin/domains'); };
      if (form.action === 'add') {
        if (!domains.valid(d)) return back('Enter a domain such as hl.example.com.', 'error');
        if (domains.all().includes(d)) return back(`${d} is already on the list.`, 'error');
        try {
          await stalwart.ensureDomain(d);           // the mail server accepts mail for it
          await stalwart.ensureDkim(d);             // and signs mail from it
        } catch (e) { return back('The mail server could not add it: ' + e.message, 'error'); }
        store.update((x) => { x.settings.domains = [...new Set([...x.settings.domains, d])].sort(); });
        store.event(`Added the domain ${d}`);
        return back(`${d} was added. Press "Connect Cloudflare" on the Receiving page to set up its mail records.`, 'ok');
      }
      if (form.action === 'remove') {
        if (config.ALIAS_DOMAINS.includes(d)) return back(`${d} comes from the app's settings (ALIAS_DOMAINS); change it there.`, 'error');
        const inUse = (await allAddresses()).filter((a) => domains.of(a) === d);
        if (inUse.length) return back(`Remove the addresses on ${d} first: ${inUse.join(', ')}.`, 'error');
        store.update((x) => { x.settings.domains = x.settings.domains.filter((y) => y !== d); });
        store.event(`Removed the domain ${d}`);
        return back(`${d} was removed from the list.`, 'ok');
      }
      return back('Unknown change.', 'error');
    }
    const fl = takeFlash(s);
    // How each domain looks right now (each part separately, so one failure doesn't hide the rest).
    const rows = [];
    const live = cloudflare.configured();
    for (const d of domains.all()) {
      const row = { domain: d, main: d === DOMAIN, fixed: config.ALIAS_DOMAINS.includes(d), server: false, dkim: false, zone: null, routing: null, error: null };
      try { row.server = Boolean(await stalwart.getDomainId(d)); row.dkim = Boolean(await stalwart.dkimPublicKey(d)); } catch (e) { row.error = e.message; }
      if (live) {
        try {
          const z = await cloudflare.zoneFor(d);
          row.zone = z ? z.name : '';
          if (z) row.routing = (await cloudflare.routingStatus(d)).enabled;
        } catch (e) { row.error = e.message; }
      }
      row.addresses = (await allAddresses().catch(() => [])).filter((a) => domains.of(a) === d).length;
      rows.push(row);
    }
    return U.html(res, V.adminDomainsPage({ csrf, rows, cfReady: live, flashMsg: fl.msg, flashKind: fl.kind }));
  }

  // The Sending page.
  if (pathname === '/admin/sending') {
    if (req.method === 'POST') {
      const host = String(form.host || '').trim();
      const port = Number(form.port || 587);
      const username = String(form.username || '').trim();
      if (!/^[a-z0-9.-]+$/i.test(host) || !port || !username) { s.flash = { msg: 'Fill in the server, port and username.', kind: 'error' }; return U.redirect(res, '/admin/sending'); }
      // The password goes into a secret file that only the mail server reads.
      if (form.password) store.writeSecret('relay-password', form.password);
      if (!store.hasSecret('relay-password')) { s.flash = { msg: 'Enter the password or SMTP key.', kind: 'error' }; return U.redirect(res, '/admin/sending'); }
      try {
        await stalwart.configureRelay({ host, port, username });
        store.update((x) => { x.settings.relay = { host, port, username }; });
        store.event(`Sending service set to ${host}:${port}`);
        s.flash = { msg: 'Saved. Outside mail now goes through ' + host + '.', kind: 'ok' };
      } catch (e) {
        s.flash = { msg: 'Could not apply that: ' + e.message, kind: 'error' };
      }
      return U.redirect(res, '/admin/sending');
    }
    const fl = takeFlash(s);
    return U.html(res, V.adminSendingPage({ csrf, relay: st.settings.relay, hasPassword: store.hasSecret('relay-password'), flashMsg: fl.msg, flashKind: fl.kind, records: await dnsRecords(st) }));
  }

  // "Connect Cloudflare" button.
  if (pathname === '/admin/cloudflare/connect' && req.method === 'POST') {
    // The mail server must know every domain (and have its signing key) before its records are made.
    for (const d of domains.all()) { try { await stalwart.ensureDomain(d); await stalwart.ensureDkim(d); } catch (e) { console.error('domain setup failed', d, e.message); } }
    let addresses = [];
    try { addresses = await allAddresses(); } catch { /* reported on the page */ }
    const steps = await cloudflare.connect({ workerCode: WORKER_CODE, records: await dnsRecords(store.load()), addresses });
    const failed = steps.filter((x) => !x.ok && !x.optional);
    store.event(`Cloudflare setup ran: ${failed.length ? failed.length + ' step(s) need attention' : 'all good'}`);
    s.flash = failed.length ? { msg: 'Some steps need attention. See below.', kind: 'warn' } : { msg: 'Cloudflare is connected.', kind: 'ok' };
    return U.redirect(res, '/admin/cloudflare');
  }

  // The Receiving page (save token / show live status).
  if (pathname === '/admin/cloudflare') {
    if (req.method === 'POST') {
      if (form.token) store.writeSecret('cloudflare-token', form.token.trim());
      store.event('Cloudflare token saved');
      s.flash = { msg: 'Saved. Now press "Connect Cloudflare".', kind: 'ok' };
      return U.redirect(res, '/admin/cloudflare');
    }
    const fl = takeFlash(s);
    const cf = st.settings.cloudflare;
    const live = { token: null, routing: null, tunnel: null, rules: null, error: null };
    let users = [];
    try { users = await stalwart.listUsers(); } catch { /* shown on Status */ }
    // Ask Cloudflare for the current state (each part separately, so one failure doesn't hide the rest).
    if (store.hasSecret('cloudflare-token')) {
      try { live.token = await cloudflare.verifyToken(); } catch (e) { live.error = e.message; }
      if (live.token === 'active' && cf.zoneId) {
        try {
          live.routing = {};
          for (const d of domains.all()) live.routing[d] = await cloudflare.routingStatus(d);
        } catch (e) { live.error = e.message; }
        try { live.tunnel = await cloudflare.tunnelStatus(); } catch (e) { live.error = e.message; }
        try {
          live.rules = (await cloudflare.listAllRules()).map((r) => ({
            address: cloudflare.ruleAddress(r),
            ok: r.enabled && r.actions && r.actions[0] && r.actions[0].type === 'worker' && r.actions[0].value[0] === config.WORKER_NAME,
          })).filter((r) => r.address);
        } catch (e) { live.error = e.message; }
      }
    }
    let addresses = [];
    try { addresses = await allAddresses(); } catch { /* shown on Status */ }
    return U.html(res, V.adminCloudflarePage({ csrf, cf, hasToken: store.hasSecret('cloudflare-token'), live, users, addresses, domains: domains.all(), flashMsg: fl.msg, flashKind: fl.kind }));
  }

  // The Status page.
  if (pathname === '/admin/status') {
    const q = await stalwart.queueSummary();
    return U.html(res, V.adminStatusPage({
      csrf,
      status: {
        mail: await stalwart.healthy(),
        relay: Boolean(st.settings.relay.host && store.hasSecret('relay-password')),
        relayHost: `${st.settings.relay.host}:${st.settings.relay.port}`,
        cloudflare: cloudflare.configured(),
        queued: q.queued, queueError: q.error,
      },
      log: st.log,
    }));
  }
  return U.html(res, V.messagePage('Not found', '<p>That page doesn\'t exist. <a href="/admin">Back to admin</a></p>'), 404);
}

// Delete a person's mailbox (and all their mail), stop routing their
// addresses, and sign them out. Returns { msg, kind } to show.
async function removeMailbox(u) {
  await stalwart.deleteUser(u.id);
  store.update((x) => { delete x.users[u.name]; });
  endSessionsFor(u.email);
  let msg = `${u.email} was removed.`;
  let kind = 'ok';
  if (cloudflare.configured()) {
    // Their own address and every alias stop being routed here.
    for (const a of [u.email, ...u.aliases]) {
      try { await cloudflare.removeRule(a); } catch (e) { msg += ` The Cloudflare rule for ${a} could not be removed: ${e.message}`; kind = 'warn'; }
    }
  }
  store.event(`Removed ${u.email}`);
  return { msg, kind };
}

// ---------------------------------------------------------------------------
// Mailbox management for the Accounts app (only when ACCOUNTS_URL is set and
// the administrator has allowed WebMail in Accounts). Every call must carry
// the provisioning key WebMail gave Accounts (see lib/accounts.js) and come
// from your own network. JSON in, JSON out:
//   GET  /api/provision/users                       everyone with a mailbox
//   POST /api/provision/create   { username, displayName, password, oneTime }
//   POST /api/provision/password { username, password, oneTime }
//   POST /api/provision/name     { username, displayName }
//   POST /api/provision/remove   { username }       deletes the mailbox and its mail
// A one-time password expires after OTP_DAYS and must be replaced at the
// person's next WebMail sign-in, just like one made on the People page.
// ---------------------------------------------------------------------------
async function provision(req, res, p) {
  const no = (error, status) => U.json(res, { ok: false, error }, status);
  if (!isPrivateIp(U.clientIp(req)) || !accounts.authorized(req)) return no('Not allowed.', 403);
  const meta = store.load().users;
  const users = await stalwart.listUsers();
  if (req.method === 'GET' && p === '/api/provision/users') {
    return U.json(res, {
      ok: true,
      domain: DOMAIN,
      users: users.map((u) => ({
        username: u.name, email: u.email.toLowerCase(), displayName: u.displayName || u.name,
        aliases: u.aliases, mustChange: Boolean((meta[u.name] || {}).mustChange),
      })),
    });
  }
  if (req.method !== 'POST') return no('Not found.', 404);
  const b = await U.readJson(req, 8 * 1024);
  const username = String(b.username || '').trim().toLowerCase();
  const oneTime = Boolean(b.oneTime);
  const password = String(b.password || '');
  const expires = oneTime ? otpExpiry() : null;
  const u = users.find((x) => x.name === username);

  if (p === '/api/provision/create') {
    const displayName = String(b.displayName || '').trim().slice(0, 80) || username;
    if (!/^[a-z0-9][a-z0-9._-]{0,40}$/.test(username)) return no('Use lowercase letters, numbers, dots, dashes or underscores.', 400);
    if (RESERVED.has(username)) return no(`"${username}" is reserved.`, 400);
    if (u) return no(`${username}@${DOMAIN} already exists.`, 409);
    if ((await stalwart.addressesInUse().catch(() => new Set())).has(`${username}@${DOMAIN}`)) return no(`${username}@${DOMAIN} is already someone's extra address.`, 409);
    if (!oneTime && U.passwordProblem(password)) return no(U.passwordProblem(password), 400);
    if (!password) return no('No password given.', 400);
    await stalwart.createUser({ name: username, displayName, password, expiresAt: expires });
    const email = `${username}@${DOMAIN}`;
    store.update((x) => { x.users[username] = { displayName, mustChange: oneTime, otpExpires: expires, createdAt: new Date().toISOString(), aliases: [] }; });
    store.event(`Added ${email} (from Accounts)`);
    let warning = '';
    if (cloudflare.configured()) {
      try { await cloudflare.ensureRule(email); } catch (e) { warning = 'The Cloudflare routing rule could not be added: ' + e.message; }
    }
    return U.json(res, { ok: true, email, warning });
  }
  if (!u) return no(`${username} has no mailbox here.`, 404);
  if (p === '/api/provision/password') {
    if (!password) return no('No password given.', 400);
    await stalwart.setPassword(u.id, password, expires);
    store.update((x) => { x.users[u.name] = { ...(x.users[u.name] || { displayName: u.displayName }), mustChange: oneTime, otpExpires: expires }; });
    endSessionsFor(u.email);
    store.event(`${oneTime ? 'Reset' : 'Changed'} the password for ${u.email} (from Accounts)`);
    return U.json(res, { ok: true });
  }
  if (p === '/api/provision/name') {
    const displayName = String(b.displayName || '').trim().slice(0, 80);
    if (!displayName) return no('No name given.', 400);
    await stalwart.setDisplayName(u.id, displayName);
    store.update((x) => { x.users[u.name] = { ...(x.users[u.name] || {}), displayName }; });
    return U.json(res, { ok: true });
  }
  if (p === '/api/provision/remove') {
    const r = await removeMailbox(u);
    return U.json(res, { ok: true, warning: r.kind === 'ok' ? '' : r.msg });
  }
  return no('Not found.', 404);
}

// ---------------------------------------------------------------------------
// Sign-in check for your other home apps (POST /api/auth/check).
// The app sends { username, password } as JSON, from its server (never from a
// browser). The answer says whether they're right and who it is:
//   { ok: true, admin: true,  user: { username: 'admin', displayName: 'Administrator' } }
//   { ok: true, admin: false, user: { username: 'jane', email, displayName } }
//   { ok: false, error: '...' }
// "admin" (or "administrator") checks the WebMail admin password, so all your
// apps share one admin password. Anyone else signs in with their mailbox
// address (or just the part before the @) and password. Only addresses on
// your own network may ask, and wrong passwords are rate-limited like the
// sign-in page.
// ---------------------------------------------------------------------------
async function authCheck(req, res) {
  const ip = U.clientIp(req);
  const no = (error, status) => U.json(res, { ok: false, error }, status);
  if (!config.APP_SIGNIN) return no('Signing in to other apps with WebMail is turned off.', 403);
  if (!isPrivateIp(ip)) return no('Only apps on your own network can check sign-ins.', 403);
  const b = await U.readJson(req, 8 * 1024);
  const username = String(b.username || '').trim().toLowerCase();
  const password = String(b.password || '');
  if (!username || !password) return no('Enter your user name and password.', 400);
  const key = 'app|' + ip + '|' + username;
  if (U.rateLimited(key) || U.rateLimited('app|' + ip, 30)) return no('Too many attempts. Wait a few minutes and try again.', 429);
  const st = store.load();
  // The administrator: the WebMail admin password.
  if (username === 'admin' || username === 'administrator') {
    if (st.admin && U.scryptVerify(password, st.admin)) return U.json(res, { ok: true, admin: true, user: { username: 'admin', email: '', displayName: 'Administrator' } });
    U.noteFailure(key); U.noteFailure('app|' + ip);
    return no(st.admin ? "That password isn't right." : 'Set the WebMail admin password first (open WebMail › Admin).', 401);
  }
  // A person: their mailbox address and password.
  let found;
  try { found = await signInAddress(username); } catch { return no('The mail server is not responding. Try again in a minute.', 503); }
  if (found.error) return no(found.error, 401);
  const email = found.email;
  let sess;
  try { sess = await jmap.login(email, password); } catch { return no('The mail server is not responding. Try again in a minute.', 503); }
  if (!sess) { U.noteFailure(key); U.noteFailure('app|' + ip); return no("That user name or password isn't right.", 401); }
  const meta = st.users[localPart(email)] || {};
  if (meta.mustChange) return no('Sign in to WebMail first and choose your own password.', 403);
  if (accounts.disabled(localPart(email))) return no('This account is turned off. Ask your administrator.', 403);
  const rec = await userRecord(email).catch(() => null);
  return U.json(res, { ok: true, admin: false, user: { username: localPart(email), email, displayName: (rec && rec.displayName) || meta.displayName || localPart(email) } });
}
// Addresses on your own network: home (10.x, 172.16–31.x, 192.168.x), this
// machine, Tailscale (100.64–127.x) and the IPv6 equivalents.
function isPrivateIp(ip) {
  ip = String(ip).replace(/^::ffff:/, '');
  return /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(ip)
    || ip === '::1' || /^f[cd][0-9a-f]{2}:/i.test(ip) || /^fe80:/i.test(ip);
}

// ---------------------------------------------------------------------------
// The main web server (port 8080).
// ---------------------------------------------------------------------------
const main = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost'); // parse the path and query
  const p = url.pathname;
  try {
    if (req.method === 'GET' && STATIC.has(p)) return serveStatic(res, p);  // CSS / scripts / icon
    if (p === '/health') return U.json(res, { ok: true });                  // for container health checks
    if (p === '/login') return await handleLogin(req, res);
    if (p === '/logout' && req.method === 'POST') {
      const f = await U.readForm(req);
      if (csrfOk(req, f.csrf)) withCookies(res, endSession(req, 'user'));
      return U.redirect(res, '/login');
    }
    if (p === '/change-password') return await handleChangePassword(req, res);
    if (p === '/api/auth/check' && req.method === 'POST') return await authCheck(req, res);
    if (p.startsWith('/api/provision/')) return await provision(req, res, p);
    if (await updates.handle(req, res, p, {
      current: (r) => { const a = getSession(r, 'admin'); if (a) a.admin = true; return a; },
      csrf: csrfFor, csrfOk, readForm: U.readForm, redirect: U.redirect, loginUrl: '/admin',
      sendHtml: (r, body, status = 200) => U.html(r, body, status),
      page: (title, body, token) => V.adminShell(title, 'updates', body, token || ''), back: '',
      takeMsg: (s) => { const m = updateMsgs.get(s); updateMsgs.delete(s); return m; }, setMsg: (s, m) => updateMsgs.set(s, m),
    })) return undefined;
    if (p === '/admin' || p.startsWith('/admin/')) return await admin(req, res, p);

    const s = getSession(req, 'user');
    if (p.startsWith('/api/')) {
      if (!s) return U.json(res, { error: 'Signed out', redirect: '/login' }, 401);
      return await api(req, res, s, p, url.searchParams);
    }
    if (p === '/' || p === '/mail') {
      if (!s) return U.redirect(res, '/login');
      if (s.mustChange) return U.redirect(res, '/change-password');
      return U.html(res, V.webmailPage({ csrf: csrfFor(req, res), email: s.email, displayName: s.displayName }));
    }
    return U.html(res, V.messagePage('Not found', '<p>That page doesn\'t exist. <a href="/">Go to your inbox</a></p>'), 404);
  } catch (e) {
    // Log the full error for the administrator; show a short one to the person.
    console.error(new Date().toISOString(), req.method, p, e.stack || e.message);
    if (e.status === 401 && p.startsWith('/api/')) return U.json(res, { error: 'Signed out', redirect: '/login' }, 401);
    if (p.startsWith('/api/')) return U.json(res, { error: e.message }, e.status || 500);
    return U.html(res, V.messagePage('Something went wrong', `<p>${U.esc(e.message)}</p><p><a href="/">Back</a></p>`), e.status || 500);
  }
});

// The drop-off server (port 8081): see lib/ingest.js.
const dropoff = http.createServer((req, res) => {
  ingest.handle(req, res).catch((e) => {
    console.error('drop-off error', e.message);
    if (!res.headersSent) U.send(res, 451, 'Temporary problem'); // Cloudflare will retry
  });
});

// Load settings once at start (creates the file on first run).
store.load();
// Join the Accounts app and copy its list, if ACCOUNTS_URL is set.
accounts.start();

// Wait for the mail server, then make sure it's set up (retry for ~5 minutes).
(async function setup() {
  for (let attempt = 1; attempt <= 60; attempt++) {
    try {
      if (await stalwart.healthy()) {
        const changes = await stalwart.ensureSetup();
        // The extra domains too (from ALIAS_DOMAINS or the Domains page), so
        // aliases on them work before Cloudflare is connected for them.
        for (const d of domains.extra()) {
          try {
            const had = await stalwart.getDomainId(d);
            await stalwart.ensureDomain(d);
            if (await stalwart.ensureDkim(d, { reload: false })) changes.push(`dkim ${d}`);
            if (!had) changes.push(`domain ${d}`);
          } catch (e) { console.error('domain setup failed', d, e.message); }
        }
        if (changes.some((c) => c.startsWith('dkim '))) await stalwart.reloadSettings();
        console.log('mail server setup checked', changes.length ? 'changed: ' + changes.join(', ') : '(no changes)');
        if (changes.length) store.event('Mail server settings updated: ' + changes.join(', '));
        return;
      }
    } catch (e) {
      console.error('mail server setup failed:', e.message);
    }
    await new Promise((r) => setTimeout(r, 5000)); // wait 5 s and try again
  }
})();

// Start listening.
main.listen(config.WEB_PORT, () => console.log(`${config.APP_NAME} listening on ${config.WEB_PORT}`));
dropoff.listen(config.INGEST_PORT, () => console.log(`Mail drop-off listening on ${config.INGEST_PORT}`));

