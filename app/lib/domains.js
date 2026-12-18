'use strict';
// ============================================================================
// domains.js — which mail domains this server handles: the main MAIL_DOMAIN
// (everyone's own address) plus any extra domains for alias addresses, set in
// ALIAS_DOMAINS or admin › Domains.
// ============================================================================
const config = require('./config'); // MAIL_DOMAIN
const store = require('./store');   // the list of extra domains

// Every domain, main one first: ["mail.example.com", "hl.example.com", ...].
function all() {
  return [config.MAIL_DOMAIN, ...store.load().settings.domains];
}
// Only the extra (alias) domains.
function extra() {
  return store.load().settings.domains.slice();
}
// The domain part of an address, lower case ("" if there isn't one).
function of(address) {
  const s = String(address || '').toLowerCase();
  return s.includes('@') ? s.slice(s.lastIndexOf('@') + 1) : '';
}
// True if mail for `address` belongs on this server.
function isOurs(address) {
  return all().includes(of(address));
}
// A name that looks like a domain: letters, digits and dashes between dots.
function valid(name) {
  return /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(String(name || ''));
}

module.exports = { all, extra, of, isOurs, valid };
