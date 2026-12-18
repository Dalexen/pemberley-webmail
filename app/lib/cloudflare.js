'use strict';
// ============================================================================
// cloudflare.js — sets up receiving mail through Cloudflare, using an API
// token the administrator pastes into the admin page:
//   1. turns on Email Routing for the mail domain (refusing if another mail
//      provider's MX records are on it),
//   2. creates a Cloudflare Tunnel so the Worker can reach this server even
//      behind CGNAT / without open ports, publishing ONLY the /ingest path,
//   3. uploads the Worker with a freshly generated signing key,
//   4. adds the SPF, DKIM and DMARC records for the mail domain,
//   5. adds one routing rule per person, pointing at the Worker.
// Every secret (tunnel key, signing key) goes straight from this server to
// Cloudflare; nobody has to copy one by hand.
//
// SAFETY: DNS changes are only ever made to the mail domain itself, its
// _dmarc and *._domainkey names, and the drop-off hostname. Anything else is
// refused in code (allowedDnsName). Records on other names, such as another
// mail provider on the main domain, are never touched.
// ============================================================================
const fs = require('fs');                  // writing the tunnel key file
const path = require('path');              // its path
const crypto = require('crypto');          // generating the signing key pair
const config = require('./config');        // MAIL_DOMAIN, ZONE, INGEST_HOSTNAME, ...
const store = require('./store');          // the API token and saved ids

const API = 'https://api.cloudflare.com/client/v4'; // Cloudflare's REST API
const TUNNEL_NAME = 'pemberley';                     // name of the tunnel we create
const CLOUDFLARED_UID = 65532;                       // the cloudflared image runs as this user
const DOMAIN = config.MAIL_DOMAIN;                   // e.g. mail.example.com
const ZONE = config.ZONE;                            // e.g. example.com

// Call the Cloudflare API with the saved token. Throws with Cloudflare's own error text.
async function cf(apiPath, opts = {}) {
  const token = store.readSecret('cloudflare-token');
  if (!token) throw new Error('No Cloudflare API token saved yet.');
  const headers = { Authorization: 'Bearer ' + token };
  let body = opts.body;
  // Plain objects are sent as JSON; FormData (the Worker upload) is sent as-is.
  if (body && !(body instanceof FormData)) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(body); }
  const r = await fetch(API + apiPath, { method: opts.method || 'GET', headers, body });
  const j = await r.json().catch(() => ({})); // some errors aren't JSON
  if (!r.ok || j.success === false) {
    const msg = (j.errors && j.errors.map((e) => `${e.code}: ${e.message}`).join('; ')) || `HTTP ${r.status}`;
    throw new Error('Cloudflare: ' + msg);
  }
  return j;
}

// Saved Cloudflare settings (ids found during setup).
function settings() { return store.load().settings.cloudflare; }

// True once "Connect Cloudflare" has fully succeeded and a token is saved.
function configured() {
  const c = settings();
  return Boolean(c.zoneId && c.connected && store.hasSecret('cloudflare-token'));
}

// The only DNS names Pemberley may ever create or change.
function allowedDnsName(name) {
  name = String(name).toLowerCase().replace(/\.$/, ''); // ignore case and a trailing dot
  if (name === DOMAIN || name === `_dmarc.${DOMAIN}` || name === config.INGEST_HOSTNAME) return true;
  // DKIM keys: <selector>._domainkey.<mail domain>
  return /^[a-z0-9-]+\._domainkey\./.test(name) && name.endsWith(`._domainkey.${DOMAIN}`);
}

// Is the token valid? Returns Cloudflare's status, e.g. "active".
async function verifyToken() {
  const j = await cf('/user/tokens/verify');
  return j.result && j.result.status;
}

// Find the zone (the domain added to Cloudflare) by name.
async function findZone() {
  const j = await cf(`/zones?name=${encodeURIComponent(ZONE)}`);
  return j.result[0] || null;
}

// ---------- DNS ----------

// DNS records with this exact name (and type, if given).
async function dnsList(name, type) {
  const { zoneId } = settings();
  const j = await cf(`/zones/${zoneId}/dns_records?name=${encodeURIComponent(name)}${type ? '&type=' + type : ''}&per_page=100`);
  return j.result;
}

// Create or update one record. `match` picks which existing record is "ours"
// (e.g. the SPF TXT among several TXT records on the same name).
async function dnsUpsert({ type, name, content, proxied, match }) {
  if (!allowedDnsName(name)) throw new Error(`Refusing to change DNS for ${name}`); // the safety rule
  const { zoneId } = settings();
  const existing = (await dnsList(name, type)).filter(match || (() => true));
  if (existing.length > 1) throw new Error(`More than one ${type} record matches ${name}; fix it by hand first.`);
  const rec = { type, name, content, ttl: 1, ...(proxied !== undefined ? { proxied } : {}) }; // ttl 1 = automatic
  if (existing[0]) {
    // Already correct? Leave it alone.
    if (existing[0].content.replace(/^"|"$/g, '') === content && (proxied === undefined || existing[0].proxied === proxied)) return 'unchanged';
    await cf(`/zones/${zoneId}/dns_records/${existing[0].id}`, { method: 'PATCH', body: rec });
    return 'updated';
  }
  await cf(`/zones/${zoneId}/dns_records`, { method: 'POST', body: rec });
  return 'created';
}

// MX records on a name, as "priority host" strings.
async function mxOf(name) {
  return (await dnsList(name, 'MX')).map((r) => `${r.priority} ${r.content.toLowerCase()}`);
}

// Is Email Routing on for the mail domain? (Cloudflare's MX records are on it when it is.)
async function routingStatus() {
  const mx = await mxOf(DOMAIN);
  return { enabled: mx.some((m) => /\.mx\.cloudflare\.net$/.test(m)), mx };
}

// Turn on Email Routing for the mail domain.
//  • Refuses if another provider's MX records are on the mail domain.
//  • When the mail domain is a subdomain, checks afterwards that the main
//    domain's MX records are exactly as before, and reports loudly if not.
async function enableRouting() {
  const before = await routingStatus();
  if (before.enabled) return 'already on';
  if (before.mx.length) throw new Error(`${DOMAIN} has MX records from another provider (${before.mx.join(', ')}). Remove them first or use a different mail domain.`);
  const apexBefore = DOMAIN === ZONE ? null : (await mxOf(ZONE)).sort().join(',');
  await cf(`/zones/${settings().zoneId}/email/routing/dns`, { method: 'POST', body: { name: DOMAIN } });
  if (apexBefore !== null) {
    const apexAfter = (await mxOf(ZONE)).sort().join(',');
    if (apexAfter !== apexBefore) throw new Error(`Cloudflare changed the MX records of ${ZONE} (was: ${apexBefore || 'none'}; now: ${apexAfter}). Check Email Routing in the Cloudflare dashboard right away.`);
  }
  return 'turned on';
}

// ---------- Signing key + Worker ----------

// Make a new ECDSA P-256 key pair. The private half goes to the Worker as a
// secret; the public half stays here to check signatures.
function newSigningKey() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  return {
    publicJwk: JSON.stringify(publicKey.export({ format: 'jwk' })),
    privateJwk: JSON.stringify(privateKey.export({ format: 'jwk' })),
  };
}

// Upload (or replace) the Worker, with its two settings.
async function deployWorker(code) {
  const { accountId } = settings();
  const key = newSigningKey(); // a fresh key every time, so re-connecting rotates it
  const meta = {
    main_module: 'inbound.js',            // the file that holds the Worker
    compatibility_date: '2025-01-01',     // which Workers runtime behaviour to use
    bindings: [
      { type: 'plain_text', name: 'INGEST_URL', text: `https://${config.INGEST_HOSTNAME}/ingest` },
      { type: 'secret_text', name: 'INGEST_KEY', text: key.privateJwk },
    ],
  };
  // Workers are uploaded as a multipart form: metadata + the module file.
  const form = new FormData();
  form.append('metadata', new Blob([JSON.stringify(meta)], { type: 'application/json' }));
  form.append('inbound.js', new Blob([code], { type: 'application/javascript+module' }), 'inbound.js');
  await cf(`/accounts/${accountId}/workers/scripts/${encodeURIComponent(config.WORKER_NAME)}`, { method: 'PUT', body: form });
  // Only after a successful upload do we switch to the new public key.
  store.update((x) => { x.settings.cloudflare.ingestPublicKey = key.publicJwk; });
  return 'deployed with a new signing key';
}

// ---------- Tunnel ----------

// Create the tunnel if needed, publish only /ingest, save its key for the
// cloudflared container, and point the drop-off hostname at it.
async function ensureTunnel() {
  const { accountId } = settings();
  const list = await cf(`/accounts/${accountId}/cfd_tunnel?name=${TUNNEL_NAME}&is_deleted=false`);
  let tunnel = list.result.find((t) => t.name === TUNNEL_NAME);
  let made = 'existing';
  if (!tunnel) {
    // config_src "cloudflare" = the routes below are kept in Cloudflare, not in a local file.
    tunnel = (await cf(`/accounts/${accountId}/cfd_tunnel`, { method: 'POST', body: { name: TUNNEL_NAME, config_src: 'cloudflare' } })).result;
    made = 'created';
  }
  // Only POST /ingest goes through; every other path gets a 404 at Cloudflare's edge.
  await cf(`/accounts/${accountId}/cfd_tunnel/${tunnel.id}/configurations`, {
    method: 'PUT',
    body: { config: { ingress: [
      { hostname: config.INGEST_HOSTNAME, path: '^/ingest$', service: 'http://pemberley:8081' },
      { service: 'http_status:404' },
    ] } },
  });
  // The tunnel's run key, written where the cloudflared container reads it.
  const tok = (await cf(`/accounts/${accountId}/cfd_tunnel/${tunnel.id}/token`)).result;
  fs.mkdirSync(config.TUNNEL_DIR, { recursive: true });
  const file = path.join(config.TUNNEL_DIR, 'token');
  fs.writeFileSync(file + '.tmp', tok, { mode: 0o600 });               // owner-only
  try { fs.chownSync(file + '.tmp', CLOUDFLARED_UID, CLOUDFLARED_UID); } catch { /* not root: leave as is */ }
  fs.renameSync(file + '.tmp', file);
  // The hostname → tunnel link (proxied, so Cloudflare terminates HTTPS).
  const cname = await dnsUpsert({ type: 'CNAME', name: config.INGEST_HOSTNAME, content: `${tunnel.id}.cfargotunnel.com`, proxied: true });
  store.update((x) => { x.settings.cloudflare.tunnelId = tunnel.id; });
  return `${made}, hostname ${cname}`;
}

// Live tunnel status for the admin page.
async function tunnelStatus() {
  const { accountId, tunnelId } = settings();
  if (!tunnelId) return null;
  const t = (await cf(`/accounts/${accountId}/cfd_tunnel/${tunnelId}`)).result;
  return { status: t.status, connections: (t.connections || []).length };
}

// ---------- Routing rules ----------

// Every Email Routing rule on the zone (they come in pages of 50).
async function listRules() {
  const { zoneId } = settings();
  const out = [];
  for (let page = 1; page < 20; page++) {
    const j = await cf(`/zones/${zoneId}/email/routing/rules?page=${page}&per_page=50`);
    out.push(...j.result);
    if (j.result.length < 50) break; // last page
  }
  return out;
}

// The address a rule matches, if it's a simple "to = address" rule.
function ruleAddress(rule) {
  const m = (rule.matchers || []).find((x) => x.type === 'literal' && x.field === 'to');
  return m ? m.value.toLowerCase() : null;
}

// Make sure mail for `address` goes to our Worker.
async function ensureRule(address) {
  if (!address.toLowerCase().endsWith('@' + DOMAIN)) throw new Error(`Refusing to route ${address}`); // only our domain
  const { zoneId } = settings();
  const existing = (await listRules()).find((r) => ruleAddress(r) === address.toLowerCase());
  const body = {
    name: `Pemberley: ${address}`,                                // how we recognise our own rules
    enabled: true,
    matchers: [{ type: 'literal', field: 'to', value: address }],
    actions: [{ type: 'worker', value: [config.WORKER_NAME] }],
  };
  if (existing) {
    const a = existing.actions && existing.actions[0];
    if (a && a.type === 'worker' && a.value && a.value[0] === config.WORKER_NAME && existing.enabled) return 'unchanged';
    await cf(`/zones/${zoneId}/email/routing/rules/${existing.id || existing.tag}`, { method: 'PUT', body });
    return 'updated';
  }
  await cf(`/zones/${zoneId}/email/routing/rules`, { method: 'POST', body });
  return 'created';
}

// Remove our rule for `address` (rules someone else made are left alone).
async function removeRule(address) {
  const { zoneId } = settings();
  const existing = (await listRules()).find((r) => ruleAddress(r) === address.toLowerCase() && (r.name || '').startsWith('Pemberley:'));
  if (!existing) return 'none';
  await cf(`/zones/${zoneId}/email/routing/rules/${existing.id || existing.tag}`, { method: 'DELETE' });
  return 'deleted';
}

// ---------- The whole setup ----------

// Run every step, recording each result for the admin page.
// records: [{ type, fqdn, value, kind }] (from server.js); users: [{ email }].
async function connect({ workerCode, records, users }) {
  const steps = []; // [{ label, ok, optional, detail }]
  // Run one step and record how it went; returns true on success.
  const step = async (label, fn, { optional } = {}) => {
    try { steps.push({ label, ok: true, detail: String((await fn()) ?? 'done') }); return true; } catch (e) { steps.push({ label, ok: false, optional: Boolean(optional), detail: e.message }); return false; }
  };
  // Save the results and whether everything required worked.
  const finish = () => {
    const ok = steps.filter((s) => !s.ok && !s.optional).length === 0;
    store.update((x) => { x.settings.cloudflare.connected = ok; x.settings.cloudflare.lastSetup = { at: new Date().toISOString(), steps }; });
    return steps;
  };
  // 1. The token works.
  if (!(await step('API token', async () => {
    const s = await verifyToken();
    if (s !== 'active') throw new Error('Token is ' + s);
    return 'active';
  }))) return finish();
  // 2. The token can see the zone; remember its ids.
  if (!(await step(`Find ${ZONE}`, async () => {
    const z = await findZone();
    if (!z) throw new Error(`The token can't see ${ZONE}. Give it access to that zone.`);
    store.update((x) => { x.settings.cloudflare.zoneId = z.id; x.settings.cloudflare.accountId = z.account.id; });
    return 'found';
  }))) return finish();
  // 3. Email Routing for the mail domain.
  const routing = await step(`Email Routing on ${DOMAIN}`, enableRouting);
  // 4–5. Tunnel and Worker.
  await step('Tunnel for the drop-off', ensureTunnel);
  await step('Mail Worker', () => deployWorker(workerCode));
  // 6. SPF / DKIM / DMARC. SPF is optional because Cloudflare may already manage it.
  for (const r of records.filter((x) => x.type === 'TXT')) {
    const isSpf = /^v=spf1/i.test(r.value);
    const isDmarc = /^v=DMARC1/i.test(r.value);
    await step(`DNS: ${r.kind}`, () => dnsUpsert({
      type: 'TXT', name: r.fqdn, content: r.value,
      match: isSpf ? ((x) => /v=spf1/i.test(x.content)) : isDmarc ? ((x) => /v=DMARC1/i.test(x.content)) : ((x) => /v=DKIM1/i.test(x.content)),
    }), { optional: isSpf });
  }
  // 7. One rule per person (only once routing is on).
  if (routing) for (const u of users) await step(`Route ${u.email}`, () => ensureRule(u.email));
  return finish();
}

module.exports = {
  configured, listRules, ensureRule, removeRule, verifyToken, ruleAddress, connect, tunnelStatus,
  routingStatus, allowedDnsName, DOMAIN, ZONE,
};
