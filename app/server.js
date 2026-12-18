'use strict';
// ============================================================================
// server.js — Pemberley WebMail's web server. It runs two small servers:
//   • port 8080 (WEB_PORT): webmail for people and the admin pages. Keep this
//     on your own network (home Wi-Fi, VPN such as Tailscale); don't publish it.
//   • port 8081 (INGEST_PORT): the mail drop-off for the Cloudflare Worker,
//     reached only through the Cloudflare Tunnel (see lib/ingest.js).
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

const DOMAIN = config.MAIL_DOMAIN;                            // e.g. mail.example.com
const PUBLIC = path.join(__dirname, 'public');                // folder of static files
// The Worker's source code, uploaded to Cloudflare by "Connect Cloudflare".
const WORKER_CODE = fs.readFileSync(path.join(__dirname, 'worker', 'inbound.js'), 'utf8');
// Addresses nobody may take (they're used for system mail).
const RESERVED = new Set(['admin', 'administrator', 'root', 'postmaster', 'abuse', 'hostmaster', 'webmaster', 'mailer-daemon', 'noreply', 'no-reply']);

// ---------------------------------------------------------------------------
// Sessions: kept in memory (signing everyone out on restart is fine here).
// ---------------------------------------------------------------------------
const sessions = new Map();                        // session id → { kind, ...data, seen }
const IDLE = { user: 12 * 3600e3, admin: 2 * 3600e3 }; // idle time-out: 12 h for mail, 2 h for admin
const COOKIE = { user: 'pm_sid', admin: 'pm_admin' };  // cookie name for each kind

// The current session of `kind` ('user' or 'admin'), or null.
function getSession(req, kind) {
  const id = U.parseCookies(req.headers.cookie)[COOKIE[kind]]; // session id from the cookie
  const s = id && sessions.get(id);
  if (!s || s.kind !== kind) return null;                       // unknown or wrong kind
  if (Date.now() - s.seen > IDLE[kind]) { sessions.delete(id); return null; } // timed out
  s.seen = Date.now();                                          // still active: refresh
  return s;
}
// Start a session; returns the Set-Cookie value. HttpOnly = scripts can't read it;
// SameSite=Strict = other sites can't make the browser send it.
function startSession(kind, data) {
  const id = U.randomToken(32);
  sessions.set(id, { kind, ...data, seen: Date.now() });
  return `${COOKIE[kind]}=${id}; Path=/; HttpOnly; SameSite=Strict`;
}
// End a session; returns a Set-Cookie value that deletes the cookie.
function endSession(req, kind) {
  const id = U.parseCookies(req.headers.cookie)[COOKIE[kind]];
  if (id) sessions.delete(id);
  return `${COOKIE[kind]}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`;
}
// End every session belonging to an address (after a reset or removal).
function endSessionsFor(email) {
  for (const [id, s] of sessions) if (s.kind === 'user' && s.email === email) sessions.delete(id);
}
// Every 10 minutes, forget sessions that timed out.
setInterval(() => {
  const now = Date.now();
  for (const [id, s] of sessions) if (now - s.seen > IDLE[s.kind]) sessions.delete(id);
}, 10 * 60e3).unref();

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
const STATIC = new Set(['/classic.css', '/style.css', '/icons.js', '/app.js', '/admin.js', '/auth.js', '/icon.svg']); // the only files served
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
// The mail server's record for an address, or null.
async function userRecord(email) {
  return (await stalwart.listUsers()).find((u) => u.email.toLowerCase() === email.toLowerCase()) || null;
}
// Only allow redirects to our own pages after sign-in (never to another site).
function safeNext(next) {
  return next && next.startsWith('/') && !next.startsWith('//') ? next : '/';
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
  const email = normalizeEmail(f.email);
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
  }));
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

  // Folders with counts.
  if (pathname === '/api/mailboxes') return U.json(res, { mailboxes: await jmap.mailboxes(s) });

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

  // Send a message.
  if (pathname === '/api/send' && req.method === 'POST') {
    await jmap.sendEmail(s, await U.readJson(req), s.displayName);
    return U.json(res, { ok: true });
  }
  // Save a draft.
  if (pathname === '/api/draft' && req.method === 'POST') {
    return U.json(res, { id: await jmap.saveDraft(s, await U.readJson(req), s.displayName) });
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
  // SPF: which servers may send for the domain (Cloudflare forwarding + the sending service).
  out.push({ type: 'TXT', kind: 'SPF', fqdn: DOMAIN, value: `v=spf1 include:_spf.mx.cloudflare.net${include ? ' include:' + include : ''} ~all`,
    note: 'SPF. Cloudflare adds one when Email Routing is turned on; Pemberley updates that one rather than adding a second.' });
  // DKIM: the public half of the signing key the mail server uses.
  try {
    const pub = await stalwart.dkimPublicKey();
    if (pub) out.push({ type: 'TXT', kind: 'DKIM', fqdn: `${stalwart.DKIM_SELECTOR}._domainkey.${DOMAIN}`, value: `v=DKIM1; k=rsa; p=${pub}`, note: 'DKIM. Proves mail from this server is really yours.' });
  } catch (e) { console.error('dkim lookup failed', e.message); }
  // DMARC: what receivers should do with mail that fails SPF and DKIM. Starts as "report only".
  out.push({ type: 'TXT', kind: 'DMARC', fqdn: `_dmarc.${DOMAIN}`, value: 'v=DMARC1; p=none; adkim=r; aspf=r', note: 'DMARC. Starts in watch-only mode; once sending works you can change p=none to p=quarantine.' });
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
    withCookies(res, startSession('admin', {}));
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
      csrf, users, meta: st.users, flashMsg: err || fl.msg, flashKind: err ? 'error' : fl.kind, otp: fl.otp, cfReady: cloudflare.configured(),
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
    store.update((x) => { x.users[username] = { displayName, mustChange: otp, otpExpires: expires, createdAt: new Date().toISOString() }; });
    store.event(`Added ${email}${otp ? ' with a one-time password' : ''}`);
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
      await stalwart.deleteUser(u.id);
      store.update((x) => { delete x.users[u.name]; });
      endSessionsFor(u.email);
      let note = `${u.email} was removed.`;
      let kind = 'ok';
      if (cloudflare.configured()) {
        try { await cloudflare.removeRule(u.email); } catch (e) { note += ' The Cloudflare rule could not be removed: ' + e.message; kind = 'warn'; }
      }
      store.event(`Removed ${u.email}`);
      s.flash = { msg: note, kind };
    }
    return U.redirect(res, '/admin/users');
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
    let users = [];
    try { users = await stalwart.listUsers(); } catch { /* reported on the page */ }
    const steps = await cloudflare.connect({ workerCode: WORKER_CODE, records: await dnsRecords(store.load()), users });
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
        try { live.routing = await cloudflare.routingStatus(); } catch (e) { live.error = e.message; }
        try { live.tunnel = await cloudflare.tunnelStatus(); } catch (e) { live.error = e.message; }
        try {
          live.rules = (await cloudflare.listRules()).map((r) => ({
            address: cloudflare.ruleAddress(r),
            ok: r.enabled && r.actions && r.actions[0] && r.actions[0].type === 'worker' && r.actions[0].value[0] === config.WORKER_NAME,
          })).filter((r) => r.address);
        } catch (e) { live.error = e.message; }
      }
    }
    return U.html(res, V.adminCloudflarePage({ csrf, cf, hasToken: store.hasSecret('cloudflare-token'), live, users, flashMsg: fl.msg, flashKind: fl.kind }));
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

// Wait for the mail server, then make sure it's set up (retry for ~5 minutes).
(async function setup() {
  for (let attempt = 1; attempt <= 60; attempt++) {
    try {
      if (await stalwart.healthy()) {
        const changes = await stalwart.ensureSetup();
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

