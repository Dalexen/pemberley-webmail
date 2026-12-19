'use strict';
// ============================================================================
// accounts.js — WebMail's link to the Accounts app (optional: ACCOUNTS_URL).
//
// Accounts keeps one list of people for all the home apps. WebMail stays the
// place where mailboxes and their passwords live (mail apps on phones and
// computers sign in to the mail server directly), so the two work together:
//
//  • WebMail "joins" Accounts once: it sends Accounts a SHA-256 of a key it
//    made (to prove who it is later) and a second key, the "provisioning
//    key", that Accounts uses to call WebMail back. The administrator allows
//    the join on Accounts' Apps page. Both keys stay in accounts-link.json
//    (readable by this app only); WebMail keeps only a SHA-256 of the
//    provisioning key.
//  • Accounts can then create, reset and remove mailboxes
//    through /api/provision/... (see server.js), so adding a person in
//    Accounts gives them an email address with the same password.
//  • When someone changes their password here, WebMail tells Accounts, so
//    every app takes the new one at once.
//  • Every few minutes WebMail copies who Accounts has turned off: people
//    without WebMail access can't use the WebMail pages, and people turned
//    off entirely aren't accepted when other apps ask WebMail to check a
//    password either. (Their mail keeps arriving, and mail apps keep
//    working: those sign in to the mail server itself.)
// Without ACCOUNTS_URL none of this runs and WebMail works exactly as before.
// ============================================================================
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const config = require('./config');

const base = String(config.ACCOUNTS_URL || '').trim().replace(/\/+$/, '');
const FILE = path.join(config.DATA_DIR, 'accounts-link.json');
const SYNC_MS = 5 * 60e3;
const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');

// { id, key, provisionKey, provisionKeyHash, status, blocked: [user names], disabled: [user names], syncedAt, error }
let link = {};
try { link = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { link = {}; }
function save() {
  fs.mkdirSync(config.DATA_DIR, { recursive: true });
  fs.writeFileSync(FILE + '.tmp', JSON.stringify(link, null, 1), { mode: 0o600 });
  fs.renameSync(FILE + '.tmp', FILE);
}

// Talk to Accounts with WebMail's key. { reachable: false } if it can't be asked now.
async function call(method, p, body) {
  let r;
  try {
    r = await fetch(base + p, {
      method,
      headers: { 'Content-Type': 'application/json', ...(link.key ? { Authorization: `Bearer ${link.id}.${link.key}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(8000),
    });
  } catch { return { reachable: false }; }
  if (r.status >= 500 || r.status === 404) return { reachable: false };
  const j = await r.json().catch(() => ({}));
  return { reachable: true, status: r.status, ...j };
}

// Ask to join (again). The provisioning key is sent only here.
async function join() {
  if (!link.key) {
    link.id = crypto.randomBytes(6).toString('hex');
    link.key = crypto.randomBytes(32).toString('base64url');
    link.provisionKey = crypto.randomBytes(32).toString('base64url');
    link.provisionKeyHash = sha256(link.provisionKey);
    link.status = 'new';
    save();
  }
  const r = await call('POST', '/api/apps/join', {
    id: link.id, app: 'webmail', name: config.APP_NAME, keyHash: sha256(link.key), provisionKey: link.provisionKey,
  });
  if (!r.reachable) { link.error = "Accounts can't be reached."; return; }
  if (r.status === 409) { link.key = ''; link.status = 'new'; save(); return; }
  link.status = r.appStatus || 'pending';
  link.error = r.status >= 400 ? (r.error || 'Accounts refused.') : '';
  save();
}

// Copy who Accounts has turned off for WebMail.
async function sync() {
  if (!base) return;
  if (!link.key || link.status === 'new') { await join(); if (!link.key) await join(); }
  const r = await call('GET', '/api/directory');
  if (!r.reachable) { link.error = "Accounts can't be reached."; return; }
  if (r.status === 401) { link.status = 'new'; save(); await join(); return; }
  if (r.status === 403) { link.status = r.appStatus || 'pending'; save(); return; }
  if (r.status !== 200) { link.error = r.error || 'Accounts gave an unexpected answer.'; return; }
  link.status = 'approved';
  link.blocked = Array.isArray(r.blocked) ? r.blocked : [];
  link.disabled = Array.isArray(r.disabled) ? r.disabled : [];
  link.syncedAt = Date.now();
  link.error = '';
  save();
}

// True if Accounts has turned this person off for WebMail.
const blocked = (username) => Boolean(base && link.status === 'approved' && (link.blocked || []).includes(String(username).toLowerCase()));

// True if Accounts has turned this person off entirely.
const disabled = (username) => Boolean(base && link.status === 'approved' && (link.disabled || []).includes(String(username).toLowerCase()));

// True if a request carries the provisioning key (and Accounts has allowed WebMail).
function authorized(req) {
  if (!base || link.status !== 'approved' || !link.provisionKeyHash) return false;
  const m = /^Bearer (.+)$/.exec(String(req.headers.authorization || ''));
  if (!m) return false;
  const got = Buffer.from(sha256(m[1]));
  const want = Buffer.from(link.provisionKeyHash);
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}

// Tell Accounts someone's new password (after they change it here), so
// every app accepts it right away. Never fails loudly: Accounts also learns
// it the next time that person signs in anywhere.
async function passwordChanged(username, password) {
  if (!base || link.status !== 'approved') return;
  const r = await call('POST', '/api/apps/password', { username, password });
  if (!r.reachable || r.status !== 200) console.error('could not tell Accounts about a new password:', r.error || 'not reachable');
}

function start() {
  if (!base) return;
  setTimeout(() => sync().catch((e) => { link.error = e.message; }), 3000).unref();
  setInterval(() => {
    if (link.status !== 'approved' || Date.now() - (link.syncedAt || 0) >= SYNC_MS) sync().catch((e) => { link.error = e.message; });
  }, 60e3).unref();
}

const status = () => ({ url: base, status: base ? (link.status || 'new') : 'off', syncedAt: link.syncedAt || null, error: link.error || '' });

module.exports = { start, sync, blocked, disabled, authorized, passwordChanged, status, enabled: () => Boolean(base) };
