'use strict';
// ============================================================================
// ingest.js — the mail "drop-off". The Cloudflare Worker (worker/inbound.js)
// POSTs each incoming message here through a Cloudflare Tunnel. Before
// accepting anything we check the Worker's digital signature, so nobody else
// can push mail in even if they find the address.
//
// Signature scheme (must match worker/inbound.js):
//   text   = "pemberley-ingest-v1\n" + timestamp + "\n" + from + "\n" + to + "\n" + sha256hex(body)
//   sig    = ECDSA P-256 / SHA-256 over text, raw r||s, base64url-encoded
// ============================================================================
const crypto = require('crypto');   // hashing and signature checks
const config = require('./config'); // INGEST_PUBLIC_KEY
const store = require('./store');   // the public key saved by "Connect Cloudflare"
const smtp = require('./smtp');     // hands the message to the mail server
const U = require('./util');        // readBody, send
const domains = require('./domains'); // which domains are ours

// Signatures already used, so a captured request can't be replayed: signature → expiry time.
const seen = new Map();
// How old a signed request may be (the Worker signs right before sending).
const MAX_AGE_MS = 5 * 60 * 1000;

// The Worker's public key as a Node KeyObject, or null if Cloudflare isn't connected yet.
function publicKey() {
  // An environment variable wins; otherwise use the key saved during "Connect Cloudflare".
  const jwkText = config.INGEST_PUBLIC_KEY || store.load().settings.cloudflare.ingestPublicKey;
  if (!jwkText) return null;
  try {
    // The key is stored as JSON Web Key text; Node can import that directly.
    return crypto.createPublicKey({ key: JSON.parse(jwkText), format: 'jwk' });
  } catch {
    return null; // unreadable key: treat as not configured
  }
}

// Check one request's signature. Returns an error string, or null if it's valid.
function verify({ key, timestamp, signature, from, to, body }) {
  // The timestamp must be a number of milliseconds…
  const t = Number(timestamp);
  if (!Number.isFinite(t)) return 'missing timestamp';
  // …and recent (allowing a little clock difference either way).
  if (Math.abs(Date.now() - t) > MAX_AGE_MS) return 'stale request';
  // Reject a signature we've already accepted.
  if (seen.has(signature)) return 'replayed request';
  // Rebuild exactly the text the Worker signed.
  const digest = crypto.createHash('sha256').update(body).digest('hex');
  const text = `pemberley-ingest-v1\n${timestamp}\n${from}\n${to}\n${digest}`;
  let ok = false;
  try {
    // WebCrypto signatures are raw r||s ("ieee-p1363"), not the DER form Node defaults to.
    ok = crypto.verify('sha256', Buffer.from(text), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url'));
  } catch {
    ok = false; // malformed signature
  }
  if (!ok) return 'bad signature';
  // Remember it until it would be too old anyway.
  seen.set(signature, Date.now() + MAX_AGE_MS * 2);
  return null;
}

// Every few minutes, forget remembered signatures that have expired.
setInterval(() => {
  const now = Date.now();
  for (const [sig, until] of seen) if (until < now) seen.delete(sig);
}, 60 * 1000).unref(); // unref: this timer alone shouldn't keep the process running

// Remove every copy of header `name` from a raw message (only from the header
// block at the top, including its folded continuation lines). Returns a Buffer.
function stripHeader(raw, name) {
  const text = raw.toString('latin1');            // latin1 keeps every byte as one character
  const m = /\r?\n\r?\n/.exec(text);              // the blank line that ends the headers
  if (!m) return raw;                              // no body: leave it alone
  const head = text.slice(0, m.index);
  const lines = head.split(/\r?\n/);
  const out = [];
  let skipping = false;
  for (const line of lines) {
    if (/^[ \t]/.test(line)) { if (!skipping) out.push(line); continue; } // a folded continuation line
    skipping = line.toLowerCase().startsWith(name.toLowerCase() + ':');
    if (!skipping) out.push(line);
  }
  if (out.length === lines.length) return raw;    // nothing removed
  return Buffer.from(out.join('\r\n') + text.slice(m.index), 'latin1');
}

// The HTTP handler for the drop-off port.
async function handle(req, res) {
  // Only the path, without any query string.
  const p = new URL(req.url, 'http://localhost').pathname;
  // A health check that reveals nothing.
  if (p === '/ingest/health') return U.send(res, 200, 'ok', { 'Content-Type': 'text/plain' });
  // Anything other than POST /ingest doesn't exist.
  if (p !== '/ingest' || req.method !== 'POST') return U.send(res, 404, 'Not found');
  // No key yet: ask Cloudflare to retry later (451 = temporary).
  const key = publicKey();
  if (!key) return U.send(res, 451, 'This mail server is not connected to Cloudflare yet');
  // The envelope addresses exactly as the Worker signed them…
  const rawTo = String(req.headers['x-envelope-to'] || '').trim();
  const from = String(req.headers['x-envelope-from'] || '').trim();
  // …and the recipient in lower case for our checks. It must be on one of our domains.
  const to = rawTo.toLowerCase();
  if (!/^[^@\s<>]+@[^@\s<>]+$/.test(to) || !domains.isOurs(to)) return U.send(res, 550, `${to} is not handled here`);
  // A sender address with spaces or angle brackets is malformed.
  if (from && !/^[^\s<>]+$/.test(from)) return U.send(res, 550, 'Bad sender address');
  // Read the message (Cloudflare's limit is 25 MiB; allow a little more).
  let raw;
  try { raw = await U.readBody(req, 30 * 1024 * 1024); } catch { return U.send(res, 550, 'Message too large'); }
  // Check the signature before doing anything with the message.
  const problem = verify({
    key,
    timestamp: req.headers['x-pemberley-timestamp'],
    signature: String(req.headers['x-pemberley-signature'] || ''),
    from, to: rawTo, body: raw,
  });
  if (problem) {
    console.warn(new Date().toISOString(), 'drop-off refused:', problem);
    return U.send(res, 403, 'Forbidden');
  }
  // Note which address it was delivered to (the alias-inbox filing rule reads
  // this), after removing any copy of that header the sender put in themselves.
  raw = Buffer.concat([Buffer.from(`X-WebMail-Delivered-To: ${to}\r\n`, 'latin1'), stripHeader(raw, 'X-WebMail-Delivered-To')]);
  // Hand it to the mail server, which files it (and runs its spam filter).
  const r = await smtp.deliver({ from, to, raw });
  if (r.ok) {
    console.log(new Date().toISOString(), 'inbound delivered', to, raw.length, 'bytes');
    return U.send(res, 200, 'delivered');
  }
  // Permanent problems (e.g. no such mailbox) become 550; others 451 so Cloudflare retries.
  console.log(new Date().toISOString(), 'inbound failed', to, r.code, r.reply);
  return U.send(res, r.permanent ? 550 : 451, r.reply.slice(0, 300));
}

module.exports = { handle, verify, publicKey, stripHeader };
