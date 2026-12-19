'use strict';
// ============================================================================
// stalwart.js — administrator access to the Stalwart mail server (v1.x).
// WebMail never stores mail itself; it asks Stalwart to create accounts,
// change passwords, set up the sending service and so on, using Stalwart's
// JMAP management API ("x:" objects) with the admin password from /secrets.
// ============================================================================
const fs = require('fs');                         // reading the admin password file
const path = require('path');                     // building the secrets file path
const crypto = require('crypto');                 // generating the DKIM signing key
const config = require('./config');               // MAIL_DOMAIN, STALWART_URL, ...

// The JMAP "capabilities" every admin request declares: core JMAP + Stalwart's admin objects.
const USING = ['urn:ietf:params:jmap:core', 'urn:stalwart:jmap'];
// DKIM "selector": the name of our signing key in DNS (pemberley._domainkey.<domain>).
const DKIM_SELECTOR = 'pemberley';

// The mail server's admin password. stalwart-start.sh generated it the first
// time the mail server started; it only ever lives in /secrets and in memory.
function adminPassword() {
  return fs.readFileSync(path.join(config.SECRETS_DIR, 'stalwart-admin'), 'utf8').trim();
}
// Build the HTTP Basic login header for the mail server's admin account.
function adminAuth() {
  // Basic auth = "Basic " + base64("user:password").
  return 'Basic ' + Buffer.from('admin:' + adminPassword()).toString('base64');
}

// A distinct error type so callers can tell mail-server problems apart.
class StalwartError extends Error {}

// Send a batch of JMAP method calls to the mail server and return the responses.
async function call(methodCalls) {
  // One POST to /jmap/ carries every call in the batch.
  const r = await fetch(config.STALWART_URL + '/jmap/', {
    method: 'POST',
    headers: { Authorization: adminAuth(), 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ using: USING, methodCalls }),
  });
  // Read the reply as text first so we can show it if it isn't valid.
  const text = await r.text();
  // Anything but 2xx means the request as a whole failed.
  if (!r.ok) throw new StalwartError(`Mail server returned ${r.status}: ${text.slice(0, 300)}`);
  // methodResponses is a list of [name, arguments, tag] triples.
  const out = JSON.parse(text).methodResponses;
  // A response named "error" means that particular call failed.
  for (const [name, args] of out) {
    if (name === 'error') throw new StalwartError(args.description || args.type || 'Mail server error');
  }
  return out;
}

// Make one call and return its arguments, turning "notCreated"/"notUpdated"/
// "notDestroyed" (JMAP's per-item failures) into a thrown error.
async function one(method, args) {
  // Destructure the first (only) response's arguments.
  const [[, res]] = await call([[method, args, 'r']]);
  // Check each kind of per-item failure.
  for (const key of ['notCreated', 'notUpdated', 'notDestroyed']) {
    if (res[key] && Object.keys(res[key]).length) {
      // Report the first failure's description.
      const e = Object.values(res[key])[0];
      throw new StalwartError(e.description || e.type || `${method} failed`);
    }
  }
  return res;
}

// True if the mail server answers its "am I alive?" endpoint.
async function healthy() {
  try { return (await fetch(config.STALWART_URL + '/healthz/live')).ok; } catch { return false; }
}

// Every domain the mail server knows, as name → internal id (looked up, then remembered).
let domainIds = null;
async function domainMap(fresh = false) {
  if (domainIds && !fresh) return domainIds; // already known
  // List all domains with just their names.
  const res = await one('x:Domain/get', { ids: null, properties: ['name'] });
  domainIds = new Map(res.list.map((d) => [d.name.toLowerCase(), d.id]));
  return domainIds;
}
// The internal id of one domain (the main mail domain if none is given), or null.
async function getDomainId(name = config.MAIL_DOMAIN) {
  const map = await domainMap();
  return map.get(name.toLowerCase()) || (await domainMap(true)).get(name.toLowerCase()) || null;
}
// Make sure the mail server accepts mail for `name`; returns its id.
async function ensureDomain(name) {
  const existing = await getDomainId(name);
  if (existing) return existing;
  await one('x:Domain/set', { create: { d: { name: name.toLowerCase() } } });
  domainIds = null;                         // forget the cached list
  return getDomainId(name);
}

// A list property as the mail server sends it. Lists can arrive as a JSON
// array or as an object keyed "0", "1", ...; this always gives an array.
function asList(v) {
  if (!v) return [];
  return Array.isArray(v) ? v : Object.keys(v).sort((a, b) => a - b).map((k) => v[k]);
}
// An array as the mail server wants a list written: an object keyed by position.
function toListObject(arr) {
  const out = {};
  arr.forEach((item, i) => { out[i] = item; });
  return out;
}

// Every mail account (except groups and the built-in admin), in a friendly shape.
async function listUsers() {
  // Ask only for the properties we show.
  const res = await one('x:Account/get', {
    ids: null,
    properties: ['name', 'emailAddress', 'description', 'credentials', 'roles', 'createdAt', 'usedDiskQuota', 'aliases'],
  });
  // Domain ids → names, to turn aliases into full addresses.
  const names = new Map([...(await domainMap())].map(([n, id]) => [id, n]));
  return res.list
    .filter((a) => a['@type'] !== 'Group' && a.name !== 'admin') // people only
    .map((a) => {
      // The account's password credential (accounts may also have app passwords).
      const cred = asList(a.credentials).find((c) => c['@type'] === 'Password');
      return {
        id: a.id,                                  // mail server id, used for changes
        name: a.name,                              // the part before the @
        email: a.emailAddress,                     // full address
        displayName: a.description || a.name,      // the person's name
        createdAt: a.createdAt,                    // when the account was made
        usedBytes: a.usedDiskQuota || 0,           // mailbox size
        passwordExpires: cred ? cred.expiresAt : null, // set while a one-time password is pending
        // Extra addresses that deliver to this account, e.g. ["shop@hl.example.com"].
        aliases: asList(a.aliases).filter((x) => x.enable !== false && names.has(x.domainId))
          .map((x) => `${x.name}@${names.get(x.domainId)}`.toLowerCase()),
      };
    })
    .sort((x, y) => x.name.localeCompare(y.name)); // alphabetical
}

// Every address in use on this server (main addresses and aliases), lower case.
async function addressesInUse() {
  const set = new Set();
  for (const u of await listUsers()) { set.add(u.email.toLowerCase()); for (const a of u.aliases) set.add(a); }
  return set;
}

// Replace an account's alias list with `addresses` (full addresses on domains
// the mail server already handles).
async function setAliases(id, addresses) {
  const list = [];
  for (const addr of addresses) {
    const [name, domain] = addr.toLowerCase().split('@');
    const domainId = await getDomainId(domain);
    if (!domainId) throw new StalwartError(`The mail server doesn't handle ${domain} yet.`);
    list.push({ name, domainId, enable: true });
  }
  await one('x:Account/set', { update: { [id]: { aliases: toListObject(list) } } });
}

// The credential object Stalwart expects: one Password, optionally expiring.
function credential(secret, expiresAt) {
  return { 0: { '@type': 'Password', secret, expiresAt: expiresAt || null } };
}

// Create a mail account; returns the new account's id.
async function createUser({ name, displayName, password, expiresAt }) {
  const res = await one('x:Account/set', {
    create: {
      u: {
        '@type': 'User',                       // a person, not a group
        name,                                   // login name / local part
        domainId: await getDomainId(),          // which domain the address is on
        description: displayName,               // shown as the person's name
        credentials: credential(password, expiresAt),
        roles: { '@type': 'User' },             // ordinary user permissions
      },
    },
  });
  return res.created.u.id;
}

// Replace an account's password (used for "reset password").
async function setPassword(id, password, expiresAt) {
  await one('x:Account/set', { update: { [id]: { credentials: credential(password, expiresAt) } } });
}

// Change the name shown for an account (Accounts' "Rename").
async function setDisplayName(id, displayName) {
  await one('x:Account/set', { update: { [id]: { description: displayName } } });
}

// Remove the expiry date after someone chooses their own password.
async function clearPasswordExpiry(id) {
  await one('x:Account/set', { update: { [id]: { 'credentials/0/expiresAt': null } } });
}

// Delete an account and all of its mail.
async function deleteUser(id) {
  await one('x:Account/set', { destroy: [id] });
}

// Send everything not addressed to our own domain through a sending service
// ("smarthost"), logging in with a username and the password stored in /secrets.
async function configureRelay({ host, port, username }) {
  // Is there already a route called "smarthost"?
  const routes = await one('x:MtaRoute/get', { ids: null, properties: ['name'] });
  const existing = routes.list.find((r) => r.name === 'smarthost');
  // The route's settings. The password is read by the mail server from a file,
  // so it never appears in its configuration.
  const route = {
    host,
    port: Number(port),
    protocol: 'smtp',
    implicitTls: Number(port) === 465, // port 465 = TLS from the first byte; 587 = STARTTLS
    auth: { '@type': 'Basic', username, secret: { '@type': 'File', filePath: '/secrets/relay-password' } },
  };
  // Update the existing route, or create it.
  if (existing) await one('x:MtaRoute/set', { update: { [existing.id]: route } });
  else await one('x:MtaRoute/set', { create: { r: { '@type': 'Relay', name: 'smarthost', description: 'WebMail sending service', ...route } } });
  // Local recipients stay local; everyone else goes through the smarthost.
  await one('x:MtaOutboundStrategy/set', {
    update: { singleton: { route: { match: { 0: { if: 'is_local_domain(rcpt_domain)', then: "'local'" } }, else: "'smarthost'" } } },
  });
  // Tell the mail server to apply the new settings now.
  await reloadSettings();
}

// Ask the mail server to reload its settings.
async function reloadSettings() {
  await one('x:Action/set', { create: { a: { '@type': 'ReloadSettings' } } });
}

// One-time setup, safe to run on every start. Returns a list of what changed.
//  • creates the mail domain if it doesn't exist yet;
//  • opens an internal SMTP port (not published outside the containers) where
//    WebMail hands over mail that arrived through Cloudflare;
//  • makes that port accept mail without a login (only WebMail can reach it)
//    and checks DMARC on it, while skipping SPF/reverse-DNS checks that can't
//    work for a connection coming from inside the server;
//  • generates a DKIM signing key so outgoing mail can be proven genuine.
async function ensureSetup() {
  const changes = [];                       // what we changed this time
  const port = config.STALWART_INGEST_PORT; // usually 2525

  // 1. The domain.
  if (!(await getDomainId())) {
    await ensureDomain(config.MAIL_DOMAIN);
    changes.push('domain');
  }

  // 2. The internal hand-over port.
  const listeners = await one('x:NetworkListener/get', { ids: null, properties: ['name', 'bind'] });
  if (!listeners.list.find((l) => l.name === 'ingest')) {
    await one('x:NetworkListener/set', {
      create: { l: { name: 'ingest', bind: { [`[::]:${port}`]: true }, protocol: 'smtp', useTls: false, implicitTls: false } },
    });
    changes.push('listener');
  }

  // 3. Require a login everywhere except the public SMTP port (25) and the hand-over port.
  const authStage = await one('x:MtaStageAuth/get', { ids: ['singleton'], properties: ['require'] });
  const want = `local_port != 25 && local_port != ${port}`;
  if (authStage.list[0].require.else !== want) {
    await one('x:MtaStageAuth/set', { update: { singleton: { require: { match: {}, else: want } } } });
    changes.push('auth');
  }

  // 4. Check DMARC for incoming mail on both ports (relaxed alignment).
  const sa = await one('x:SenderAuth/get', { ids: ['singleton'], properties: ['dmarcVerify'] });
  const dm = sa.list[0].dmarcVerify || {};
  const wantIf = `local_port == 25 || local_port == ${port}`;
  if (!(dm.match && dm.match['0'] && dm.match['0'].if === wantIf)) {
    await one('x:SenderAuth/set', { update: { singleton: { dmarcVerify: { match: { 0: { if: wantIf, then: 'relaxed' } }, else: 'disable' } } } });
    changes.push('dmarc');
  }

  // 5. A DKIM key for our domain (see ensureDkim).
  if (await ensureDkim(config.MAIL_DOMAIN, { reload: false })) changes.push('dkim');

  // Apply everything at once if anything changed.
  if (changes.length) await reloadSettings();
  return changes;
}

// A DKIM signing key (RSA 2048) for `domain`, made if it doesn't have one.
// The private key goes straight to the mail server; only the public half is
// ever shown (as a DNS record). Returns true if a key was made.
async function ensureDkim(domain, { reload = true } = {}) {
  const did = await getDomainId(domain);
  if (!did) return false;
  const sigs = await one('x:DkimSignature/get', { ids: null, properties: ['domainId', 'selector'] });
  if (sigs.list.find((x) => x.domainId === did)) return false; // already has one
  const { privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  await one('x:DkimSignature/set', {
    create: { k: { '@type': 'Dkim1RsaSha256', domainId: did, selector: DKIM_SELECTOR, privateKey: { '@type': 'Text', secret: privateKey } } },
  });
  if (reload) await reloadSettings();
  return true;
}

// The DKIM public key (base64) of `domain`, for its DNS record. null if none yet.
async function dkimPublicKey(domain = config.MAIL_DOMAIN) {
  const did = await getDomainId(domain);
  const res = await one('x:DkimSignature/get', { ids: null, properties: ['domainId', 'selector', 'publicKey'] });
  const k = res.list.find((x) => x.domainId === did && x.selector === DKIM_SELECTOR);
  return k ? k.publicKey : null;
}

// How many messages are waiting in the outgoing queue (or an error message).
async function queueSummary() {
  try {
    const res = await one('x:QueuedMessage/query', {});
    return { queued: res.ids.length };
  } catch (e) {
    return { error: e.message };
  }
}

module.exports = {
  StalwartError, call, healthy, adminPassword, getDomainId, ensureDomain, listUsers, addressesInUse, setAliases, createUser, setPassword, setDisplayName,
  clearPasswordExpiry, deleteUser, configureRelay, reloadSettings, ensureSetup, ensureDkim, dkimPublicKey, queueSummary, DKIM_SELECTOR,
};
