'use strict';
// ============================================================================
// util.js — small helpers shared by the whole server: escaping HTML, reading
// request bodies, cookies, sending responses, passwords and rate limiting.
// ============================================================================
const crypto = require('crypto'); // Node's built-in cryptography (random numbers, hashing)

// Make text safe to put inside HTML by replacing the five special characters.
function esc(s) {
  // String(s ?? '') turns null/undefined into an empty string and numbers into text.
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// Read a request's whole body into one Buffer, refusing bodies over `limit` bytes.
function readBody(req, limit = 1024 * 1024) {
  // Wrap the streaming events in a Promise so callers can simply `await` it.
  return new Promise((resolve, reject) => {
    const chunks = []; // pieces of the body as they arrive
    let size = 0;      // running total of bytes received
    // Each 'data' event delivers the next piece of the body.
    req.on('data', (c) => {
      size += c.length; // count it
      // Too big: stop reading and fail with HTTP 413 "Payload Too Large".
      if (size > limit) { reject(Object.assign(new Error('Request too large'), { status: 413 })); req.destroy(); return; }
      chunks.push(c); // keep it
    });
    // 'end' means the whole body has arrived: glue the pieces together.
    req.on('end', () => resolve(Buffer.concat(chunks)));
    // Network errors end the wait with a failure.
    req.on('error', reject);
  });
}

// Read an HTML form submission (application/x-www-form-urlencoded) into an object.
async function readForm(req) {
  // Forms are small; 256 KB is plenty.
  const buf = await readBody(req, 256 * 1024);
  // URLSearchParams decodes "a=1&b=2" into pairs; Object.fromEntries makes an object.
  return Object.fromEntries(new URLSearchParams(buf.toString('utf8')));
}

// Read a JSON request body into an object (empty body = empty object).
async function readJson(req, limit) {
  // Default limit 40 MB, enough for a message with attachments referenced by id.
  const buf = await readBody(req, limit || 40 * 1024 * 1024);
  if (!buf.length) return {}; // nothing sent
  // Parse, or fail with HTTP 400 "Bad Request" if it isn't valid JSON.
  try { return JSON.parse(buf.toString('utf8')); } catch { throw Object.assign(new Error('Bad JSON'), { status: 400 }); }
}

// Turn the Cookie header ("a=1; b=2") into an object { a: '1', b: '2' }.
function parseCookies(h) {
  const out = {}; // collected cookies
  // Cookies are separated by semicolons.
  for (const part of String(h || '').split(';')) {
    const i = part.indexOf('='); // split each at the first "="
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

// Security headers sent with every page: block sniffing, framing by other sites,
// leaking the address to other sites, and running scripts from anywhere but here.
const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',          // browsers must trust our Content-Type
  'X-Frame-Options': 'SAMEORIGIN',              // only our own pages may frame us
  'Referrer-Policy': 'no-referrer',             // never tell other sites where you came from
  // Content-Security-Policy: scripts, styles and frames only from this server.
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; frame-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'",
};

// Send a response with a status code, body and extra headers (plus the security headers).
function send(res, status, body, headers = {}) {
  res.writeHead(status, { ...SECURITY_HEADERS, ...headers }); // status line + headers
  res.end(body); // the body, then close
}
// Send an HTML page (never cached, so signed-out pages don't linger).
function html(res, body, status = 200, headers = {}) {
  send(res, status, body, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
}
// Send a JSON answer to the browser's scripts.
function json(res, obj, status = 200) {
  send(res, status, JSON.stringify(obj), { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
}
// Send the browser somewhere else (303 = "see other", used after a form post).
function redirect(res, loc, headers = {}) {
  send(res, 303, '', { Location: loc, ...headers });
}

// Compare two secrets without leaking, through timing, how many characters matched.
function safeEqual(a, b) {
  const x = Buffer.from(String(a)); // first value as bytes
  const y = Buffer.from(String(b)); // second value as bytes
  // Different lengths can't match; same length → constant-time comparison.
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

// A random, URL-safe token (used for session ids and CSRF tokens).
function randomToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString('base64url');
}

// Words for easy-to-read one-time passwords like "maple-harbor-river-4821".
const WORDS = ('amber anchor apple arrow aspen autumn badger bamboo basil beacon birch bison blossom breeze brook cabin '
  + 'canyon cedar cherry cider clover cobalt comet copper coral cotton crane daisy delta dune ember falcon fern fiddle '
  + 'firefly forest fossil garden ginger glacier granite harbor hazel heron hickory honey indigo island ivory jasper '
  + 'juniper kettle lagoon lantern lemon lilac linen maple marble meadow meteor mint moss nectar nutmeg oasis ocean '
  + 'olive orchid otter pebble pepper pine planet plum prairie quartz quill raven reef ridge river robin saffron sage '
  + 'sierra spruce summit sunset thistle thunder tulip velvet violet walnut willow winter zephyr').split(' ');

// Make a one-time password: three random words and a four-digit number.
function oneTimePassword() {
  const w = () => WORDS[crypto.randomInt(WORDS.length)]; // pick one word at random
  return `${w()}-${w()}-${w()}-${crypto.randomInt(1000, 10000)}`;
}

// Hash a password with scrypt (slow on purpose, so guessing is expensive).
function scryptHash(password, salt = crypto.randomBytes(16).toString('hex')) {
  // N/r/p are scrypt's cost settings; 64 = length of the result in bytes.
  const hash = crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 }).toString('hex');
  return { salt, hash }; // store both; the salt makes equal passwords hash differently
}
// Check a password against a stored { salt, hash }.
function scryptVerify(password, rec) {
  if (!rec || !rec.salt || !rec.hash) return false; // nothing stored yet
  return safeEqual(scryptHash(password, rec.salt).hash, rec.hash); // re-hash and compare
}

// A tiny in-memory rate limiter for sign-in attempts: key → list of failure times.
const attempts = new Map();
// True if `key` has failed `max` times within the last `windowMs` milliseconds.
function rateLimited(key, max = 8, windowMs = 5 * 60 * 1000) {
  const now = Date.now();
  // Forget failures older than the window.
  const list = (attempts.get(key) || []).filter((t) => now - t < windowMs);
  attempts.set(key, list);
  return list.length >= max;
}
// Record one failed attempt for `key`.
function noteFailure(key) {
  const list = attempts.get(key) || [];
  list.push(Date.now());
  attempts.set(key, list);
}

// The address the request came from (used for rate limiting).
function clientIp(req) {
  return req.socket.remoteAddress || 'unknown';
}

// Explain what's wrong with a new password, or return null if it's acceptable.
function passwordProblem(pw) {
  if (!pw || pw.length < 10) return 'Use at least 10 characters.';
  if (pw.length > 200) return 'That password is too long.';
  // Require at least one letter and at least one non-letter.
  if (!/[A-Za-z]/.test(pw) || !/[^A-Za-z]/.test(pw)) return 'Use a mix of letters and numbers or symbols.';
  return null;
}

module.exports = {
  esc, readBody, readForm, readJson, parseCookies, send, html, json, redirect, safeEqual, randomToken,
  oneTimePassword, scryptHash, scryptVerify, rateLimited, noteFailure, clientIp, passwordProblem, SECURITY_HEADERS,
};
