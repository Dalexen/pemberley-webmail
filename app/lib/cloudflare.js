'use strict';
// ============================================================================
// cloudflare.js — sets up receiving mail through Cloudflare, using an API
// token the administrator pastes into the admin page:
//   1. turns on Email Routing for each mail domain (the main one and any alias
//      domains), refusing if another mail provider's MX records are on it,
//   2. creates a Cloudflare Tunnel so the Worker can reach this server even
//      behind CGNAT / without open ports, publishing ONLY the /ingest path,
//   3. uploads the Worker with a freshly generated signing key,
//   4. adds the SPF, DKIM and DMARC records for each mail domain,
//   5. adds one routing rule per address (people and their aliases),
//      pointing at the Worker.
// Each domain can be in a different Cloudflare zone (e.g. hl.example.com in
// example.com and hl.example.org in example.org); the token needs access to all.
// Every secret (tunnel key, signing key) goes straight from this server to
// Cloudflare; nobody has to copy one by hand.
//
// SAFETY: DNS changes are only ever made to the mail domains themselves, their
// _dmarc and *._domainkey names, and the drop-off hostname. Anything else is
// refused in code (allowedDnsName). Records on other names, such as another
// mail provider on the zone's main name, are never touched. The one exception:
// if turning on Email Routing for a subdomain makes Cloudflare add its own
// records to the zone's main name, exactly those new records are removed again
// at once, so mail there keeps going where it went before.
// ============================================================================
const fs = require('fs');                  // writing the tunnel key file
const path = require('path');              // its path
const crypto = require('crypto');          // generating the signing key pair
const config = require('./config');        // MAIL_DOMAIN, ZONE, INGEST_HOSTNAME, ...
const store = require('./store');          // the API token and saved ids
const domains = require('./domains');      // which mail domains we handle

const API = 'https://api.cloudflare.com/client/v4'; // Cloudflare's REST API
const TUNNEL_NAME = 'pemberley';                     // name of the tunnel we create
const CLOUDFLARED_UID = 65532;                       // the cloudflared image runs as this user
const DOMAIN = config.MAIL_DOMAIN;                   // e.g. mail.example.com (the main mail domain)
const ZONE = config.ZONE;                            // e.g. example.com (its zone)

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

// The only DNS names WebMail may ever create or change: each mail domain, its
// _dmarc and <selector>._domainkey names, and the drop-off hostname.
function allowedDnsName(name) {
  name = String(name).toLowerCase().replace(/\.$/, ''); // ignore case and a trailing dot
  if (name === config.INGEST_HOSTNAME) return true;
  return domains.all().some((d) => name === d || name === `_dmarc.${d}`
    || (/^[a-z0-9-]+\._domainkey\./.test(name) && name === `${name.split('.')[0]}._domainkey.${d}`));
}

// Is the token valid? Returns Cloudflare's status, e.g. "active".
async function verifyToken() {
  const j = await cf('/user/tokens/verify');
  return j.result && j.result.status;
}

// The Cloudflare zone a mail domain lives in, as { id, name, accountId }, or
// null if the token can't see it. "hl.example.com" is looked for as a zone
// itself, then "example.com". Found zones are remembered.
async function zoneFor(domain) {
  domain = domain.toLowerCase();
  const known = settings().zones[domain];
  if (known && known.id) return known;
  const labels = domain.split('.');
  const names = domain === DOMAIN ? [ZONE] : [];            // the main domain's zone may be set by hand
  for (let i = 0; i <= labels.length - 2; i++) names.push(labels.slice(i).join('.'));
  for (const name of [...new Set(names)]) {
    const j = await cf(`/zones?name=${encodeURIComponent(name)}`);
    const z = j.result[0];
    if (z) {
      const zone = { id: z.id, name: z.name, accountId: z.account.id };
      store.update((x) => { x.settings.cloudflare.zones[domain] = zone; });
      return zone;
    }
  }
  return null;
}
// zoneFor(), but failing with a clear message.
async function needZone(domain) {
  const z = await zoneFor(domain);
  if (!z) throw new Error(`The token can't see the Cloudflare zone for ${domain}. Edit the token and add that zone under Zone Resources.`);
  return z;
}

// ---------- DNS ----------

// DNS records in zone `zoneId` with this exact name (and type, if given).
async function dnsList(zoneId, name, type) {
  const j = await cf(`/zones/${zoneId}/dns_records?name=${encodeURIComponent(name)}${type ? '&type=' + type : ''}&per_page=100`);
  return j.result;
}

// Create or update one record. `match` picks which existing record is "ours"
// (e.g. the SPF TXT among several TXT records on the same name).
async function dnsUpsert({ zoneId, type, name, content, proxied, match }) {
  if (!allowedDnsName(name)) throw new Error(`Refusing to change DNS for ${name}`); // the safety rule
  const existing = (await dnsList(zoneId, name, type)).filter(match || (() => true));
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
async function mxOf(zoneId, name) {
  return (await dnsList(zoneId, name, 'MX')).map((r) => `${r.priority} ${r.content.toLowerCase()}`);
}

// Is Email Routing on for `domain`? (Cloudflare's MX records are on it when it is.)
async function routingStatus(domain = DOMAIN) {
  const z = await zoneFor(domain);
  if (!z) return { enabled: false, mx: [], noZone: true };
  const mx = await mxOf(z.id, domain);
  return { enabled: mx.some((m) => /\.mx\.cloudflare\.net$/.test(m)), mx };
}

// Records Cloudflare adds when Email Routing is turned on.
const isRoutingRecord = (r) => (r.type === 'MX' && /^route\d\.mx\.cloudflare\.net\.?$/i.test(r.content))
  || (r.type === 'TXT' && /_spf\.mx\.cloudflare\.net/i.test(r.content));

// Turn on Email Routing for `domain`.
//  • Refuses if another provider's MX records are on it.
//  • For a subdomain, checks the zone's main name before and after: any
//    routing records Cloudflare added there are removed again straight away,
//    and if its MX records still differ, it stops with a loud message.
async function enableRouting(domain) {
  const z = await needZone(domain);
  const before = await routingStatus(domain);
  if (before.enabled) return 'already on';
  if (before.mx.length) throw new Error(`${domain} has MX records from another provider (${before.mx.join(', ')}). Remove them first or use a different domain.`);
  const apex = domain === z.name ? null : z.name;
  // A snapshot of the main name's mail records.
  const snap = apex ? [...await dnsList(z.id, apex, 'MX'), ...await dnsList(z.id, apex, 'TXT')] : [];
  await cf(`/zones/${z.id}/email/routing/dns`, { method: 'POST', body: { name: domain } });
  if (!apex) return 'turned on';
  // Remove routing records that appeared on the main name because of this call.
  const ids = new Set(snap.map((r) => r.id));
  const added = [...await dnsList(z.id, apex, 'MX'), ...await dnsList(z.id, apex, 'TXT')].filter((r) => !ids.has(r.id) && isRoutingRecord(r));
  for (const r of added) await cf(`/zones/${z.id}/dns_records/${r.id}`, { method: 'DELETE' });
  const mxBefore = snap.filter((r) => r.type === 'MX').map((r) => `${r.priority} ${r.content.toLowerCase()}`).sort().join(',');
  const mxAfter = (await mxOf(z.id, apex)).sort().join(',');
  if (mxAfter !== mxBefore) throw new Error(`Cloudflare changed the MX records of ${apex} (was: ${mxBefore || 'none'}; now: ${mxAfter}). Check Email Routing in the Cloudflare dashboard right away.`);
  return added.length ? `turned on (and removed ${added.length} record(s) Cloudflare added to ${apex})` : 'turned on';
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
  const cname = await dnsUpsert({ zoneId: settings().zoneId, type: 'CNAME', name: config.INGEST_HOSTNAME, content: `${tunnel.id}.cfargotunnel.com`, proxied: true });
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

// Every Email Routing rule in a zone (they come in pages of 50).
async function listRules(zoneId = settings().zoneId) {
  const out = [];
  for (let page = 1; page < 20; page++) {
    const j = await cf(`/zones/${zoneId}/email/routing/rules?page=${page}&per_page=50`);
    out.push(...j.result);
    if (j.result.length < 50) break; // last page
  }
  return out;
}
// Rules in every zone our domains live in.
async function listAllRules() {
  const zoneIds = new Set();
  for (const d of domains.all()) { const z = await zoneFor(d); if (z) zoneIds.add(z.id); }
  const out = [];
  for (const id of zoneIds) out.push(...await listRules(id));
  return out;
}

// The address a rule matches, if it's a simple "to = address" rule.
function ruleAddress(rule) {
  const m = (rule.matchers || []).find((x) => x.type === 'literal' && x.field === 'to');
  return m ? m.value.toLowerCase() : null;
}

// Make sure mail for `address` goes to our Worker.
async function ensureRule(address) {
  address = address.toLowerCase();
  if (!domains.isOurs(address)) throw new Error(`Refusing to route ${address}`); // only our domains
  const z = await needZone(domains.of(address));
  const existing = (await listRules(z.id)).find((r) => ruleAddress(r) === address);
  const body = {
    name: `Pemberley: ${address}`,                                // how we recognise our own rules
    enabled: true,
    matchers: [{ type: 'literal', field: 'to', value: address }],
    actions: [{ type: 'worker', value: [config.WORKER_NAME] }],
  };
  if (existing) {
    const a = existing.actions && existing.actions[0];
    if (a && a.type === 'worker' && a.value && a.value[0] === config.WORKER_NAME && existing.enabled) return 'unchanged';
    await cf(`/zones/${z.id}/email/routing/rules/${existing.id || existing.tag}`, { method: 'PUT', body });
    return 'updated';
  }
  await cf(`/zones/${z.id}/email/routing/rules`, { method: 'POST', body });
  return 'created';
}

// Remove our rule for `address` (rules someone else made are left alone).
async function removeRule(address) {
  address = address.toLowerCase();
  const z = await zoneFor(domains.of(address));
  if (!z) return 'none';
  const existing = (await listRules(z.id)).find((r) => ruleAddress(r) === address && (r.name || '').startsWith('Pemberley:'));
  if (!existing) return 'none';
  await cf(`/zones/${z.id}/email/routing/rules/${existing.id || existing.tag}`, { method: 'DELETE' });
  return 'deleted';
}

// ---------- The whole setup ----------

// Run every step, recording each result for the admin page.
//   records:   [{ domain, type, kind, fqdn, value }] — SPF/DKIM/DMARC for every domain (from server.js)
//   addresses: every address that should receive mail (people and their aliases)
async function connect({ workerCode, records, addresses }) {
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
  // 2. The token can see the main domain's zone; remember its ids.
  if (!(await step(`Find ${ZONE}`, async () => {
    store.update((x) => { delete x.settings.cloudflare.zones[DOMAIN]; }); // look it up afresh
    const z = await zoneFor(DOMAIN);
    if (!z) throw new Error(`The token can't see ${ZONE}. Give it access to that zone.`);
    store.update((x) => { x.settings.cloudflare.zoneId = z.id; x.settings.cloudflare.accountId = z.accountId; });
    return 'found';
  }))) return finish();
  // 3. Email Routing for every mail domain (each in whatever zone it lives in).
  const routed = new Set();
  for (const d of domains.all()) {
    if (await step(`Email Routing on ${d}`, () => enableRouting(d))) routed.add(d);
  }
  // 4–5. Tunnel and Worker.
  await step('Tunnel for the drop-off', ensureTunnel);
  await step('Mail Worker', () => deployWorker(workerCode));
  // 6. SPF / DKIM / DMARC for each domain. SPF is optional because Cloudflare may already manage it.
  for (const r of records.filter((x) => x.type === 'TXT')) {
    const isSpf = /^v=spf1/i.test(r.value);
    const isDmarc = /^v=DMARC1/i.test(r.value);
    await step(`DNS: ${r.kind} for ${r.domain}`, async () => dnsUpsert({
      zoneId: (await needZone(r.domain)).id, type: 'TXT', name: r.fqdn, content: r.value,
      match: isSpf ? ((x) => /v=spf1/i.test(x.content)) : isDmarc ? ((x) => /v=DMARC1/i.test(x.content)) : ((x) => /v=DKIM1/i.test(x.content)),
    }), { optional: isSpf });
  }
  // 7. One rule per address (only for domains where routing is on).
  for (const a of addresses) if (routed.has(domains.of(a))) await step(`Route ${a}`, () => ensureRule(a));
  return finish();
}

module.exports = {
  configured, listRules, listAllRules, ensureRule, removeRule, verifyToken, ruleAddress, connect, tunnelStatus,
  routingStatus, enableRouting, zoneFor, allowedDnsName, DOMAIN, ZONE,
};
