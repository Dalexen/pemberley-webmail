'use strict';
// ============================================================================
// store.js — Pemberley's own small memory: one JSON file (/data/pemberley.json)
// for settings and the user list, plus one file per secret in /secrets.
// The mail itself lives in the Stalwart mail server, not here.
// ============================================================================
const fs = require('fs');                 // reading and writing files
const path = require('path');             // joining folder and file names
const config = require('./config');       // DATA_DIR, SECRETS_DIR, etc.
const { randomToken } = require('./util'); // random secrets

// Full path of the settings file.
const FILE = path.join(config.DATA_DIR, 'pemberley.json');

// The settings, loaded once and then kept in memory.
let state = null;

// What a brand-new install starts with.
function defaults() {
  return {
    version: 1,
    admin: null, // { salt, hash } of the admin password, set on first visit to /admin
    users: {},   // per person: { displayName, mustChange, otpExpires, createdAt }
    settings: {
      // The outgoing "smarthost" (sending service) details; its password is a secret file.
      relay: { host: '', port: 587, username: '' },
      // Cloudflare details (the API token is a secret file).
      cloudflare: {
        accountId: '', zoneId: '', tunnelId: '',
        connected: false,       // true after a successful "Connect Cloudflare" run
        lastSetup: null,        // results of the last run, shown on the admin page
        ingestPublicKey: '',    // the drop-off's public signature key (JSON Web Key text)
      },
    },
    log: [], // recent admin events, newest first (never contains secrets)
  };
}

// Load the settings file (once), filling in anything missing from the defaults.
function load() {
  if (state) return state; // already loaded
  const d = defaults();
  try {
    // Read and parse the file…
    const saved = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    // …then merge it over the defaults, one level deep for the settings groups.
    state = { ...d, ...saved };
    state.settings = {
      ...d.settings, ...(saved.settings || {}),
      relay: { ...d.settings.relay, ...((saved.settings || {}).relay || {}) },
      cloudflare: { ...d.settings.cloudflare, ...((saved.settings || {}).cloudflare || {}) },
    };
  } catch {
    // No file yet (first start) or unreadable: start fresh.
    state = d;
  }
  return state;
}

// Write the settings to disk safely: write a temporary file, then rename it over
// the old one, so a crash mid-write never leaves a half-written file.
function save() {
  fs.mkdirSync(config.DATA_DIR, { recursive: true }); // make sure the folder exists
  const tmp = FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(state, null, 1));
  fs.renameSync(tmp, FILE);
}

// Change the settings with a function, then save: store.update(s => { s.x = 1 }).
function update(fn) {
  load();     // make sure they're loaded
  fn(state);  // let the caller change them
  save();     // persist
  return state;
}

// Add a line to the admin activity log (kept to the latest 100 entries).
function event(text) {
  update((s) => {
    s.log.unshift({ at: new Date().toISOString(), text }); // newest first
    s.log = s.log.slice(0, 100);                           // trim
  });
}

// ---- Secret files ----
// Secrets are written only from values an admin types into the admin page, or
// generated here. They are never logged or shown back in full.

// Full path of a secret file.
function secretPath(name) { return path.join(config.SECRETS_DIR, name); }
// Read a secret ('' if it doesn't exist).
function readSecret(name) {
  try { return fs.readFileSync(secretPath(name), 'utf8').trim(); } catch { return ''; }
}
// Write a secret readable only by its owner (mode 600), using the same safe rename.
function writeSecret(name, value) {
  fs.mkdirSync(config.SECRETS_DIR, { recursive: true });
  const p = secretPath(name);
  fs.writeFileSync(p + '.tmp', value, { mode: 0o600 });
  fs.renameSync(p + '.tmp', p);
}
// True if a secret exists and isn't empty.
function hasSecret(name) { return readSecret(name).length > 0; }

module.exports = { load, save, update, event, readSecret, writeSecret, hasSecret, randomToken };
