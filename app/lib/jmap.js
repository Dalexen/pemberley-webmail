'use strict';
// ============================================================================
// jmap.js — reading and sending mail for a signed-in person, using the
// standard JMAP protocol (RFC 8620 core, RFC 8621 mail) against Stalwart.
// Every call uses that person's own login, so they only ever see their mail.
// ============================================================================
const config = require('./config'); // STALWART_URL

// JMAP capability names (which parts of the protocol a request uses).
const CORE = 'urn:ietf:params:jmap:core';          // basics
const MAIL = 'urn:ietf:params:jmap:mail';          // mailboxes and messages
const SUBMIT = 'urn:ietf:params:jmap:submission';  // sending
const STALWART = 'urn:stalwart:jmap';              // Stalwart extras (password change)
const SIEVE = 'urn:ietf:params:jmap:sieve';        // mail-filing rules (RFC 9661)

// A distinct error type for mail problems.
class JmapError extends Error {}

// HTTP Basic login header for a person.
function basic(user, password) {
  return 'Basic ' + Buffer.from(user + ':' + password).toString('base64');
}

// Sign in. Returns a session object, or null when the mail server says the
// email or password is wrong.
async function login(user, password) {
  // The JMAP "session" endpoint describes the account if the login works.
  const r = await fetch(config.STALWART_URL + '/jmap/session', { headers: { Authorization: basic(user, password) } });
  if (r.status === 401 || r.status === 403) return null;              // wrong email or password
  if (!r.ok) throw new JmapError(`Mail server returned ${r.status}`); // something else went wrong
  const s = await r.json();
  return {
    email: s.username,                     // the address the server knows them by
    password,                              // kept in memory only, for the password-change step
    accountId: s.primaryAccounts[MAIL],    // which mail account to work with
    auth: basic(user, password),           // reused for every later request
  };
}

// Send a batch of method calls for a session; returns the responses keyed by tag.
async function request(sess, methodCalls, using = [CORE, MAIL, SUBMIT]) {
  const r = await fetch(config.STALWART_URL + '/jmap/', {
    method: 'POST',
    headers: { Authorization: sess.auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ using, methodCalls }),
  });
  // 401: the password changed elsewhere; the web page sends them to sign in again.
  if (r.status === 401) throw Object.assign(new JmapError('Signed out'), { status: 401 });
  if (!r.ok) throw new JmapError(`Mail server returned ${r.status}: ${(await r.text()).slice(0, 200)}`);
  const out = (await r.json()).methodResponses;
  const byTag = {}; // tag → arguments, so callers can write `const { q, g } = ...`
  for (const [name, args, tag] of out) {
    if (name === 'error') throw new JmapError(args.description || args.type);
    byTag[tag] = args;
  }
  return byTag;
}

// Turn JMAP per-item failures into an error with a readable label.
function check(res, label) {
  for (const key of ['notCreated', 'notUpdated', 'notDestroyed']) {
    if (res && res[key] && Object.keys(res[key]).length) {
      const e = Object.values(res[key])[0];
      throw new JmapError(`${label}: ${e.description || e.type}`);
    }
  }
  return res;
}

// The person's folders, in the classic order: Inbox, Junk, Drafts, Sent, Deleted, Archive, then the rest A–Z.
async function mailboxes(sess) {
  const { m } = await request(sess, [['Mailbox/get', {
    accountId: sess.accountId, ids: null,
    properties: ['name', 'role', 'totalEmails', 'unreadEmails', 'parentId', 'sortOrder'],
  }, 'm']]);
  const order = { inbox: 0, junk: 1, drafts: 2, sent: 3, trash: 4, archive: 5 };
  return m.list.sort((a, b) => (order[a.role] ?? 9) - (order[b.role] ?? 9) || a.name.localeCompare(b.name));
}

// Map of special-folder role → folder id, e.g. { inbox: 'a', trash: 'e' }.
async function roleMap(sess) {
  const map = {};
  for (const mb of await mailboxes(sess)) if (mb.role) map[mb.role] = mb.id;
  return map;
}

// The message properties a list row needs (no bodies, to keep it quick).
const LIST_PROPS = ['id', 'threadId', 'mailboxIds', 'keywords', 'from', 'to', 'subject', 'receivedAt', 'preview', 'hasAttachment', 'size'];

// One page of messages, newest first, filtered by folder / search / unread / flagged.
async function listEmails(sess, { mailboxId, position = 0, limit = 50, search, unreadOnly, flaggedOnly }) {
  const conds = []; // filter conditions, combined with AND
  if (mailboxId) conds.push({ inMailbox: mailboxId });
  if (search) conds.push({ text: search });
  if (unreadOnly) conds.push({ notKeyword: '$seen' });
  if (flaggedOnly) conds.push({ hasKeyword: '$flagged' });
  const filter = conds.length === 1 ? conds[0] : conds.length ? { operator: 'AND', conditions: conds } : null;
  // Two calls in one trip: find the ids, then fetch those messages (the "#ids" back-reference).
  const { q, g } = await request(sess, [
    ['Email/query', { accountId: sess.accountId, filter, sort: [{ property: 'receivedAt', isAscending: false }], position, limit, calculateTotal: true }, 'q'],
    ['Email/get', { accountId: sess.accountId, '#ids': { resultOf: 'q', name: 'Email/query', path: '/ids' }, properties: LIST_PROPS }, 'g'],
  ]);
  return { total: q.total, position: q.position, emails: g.list };
}

// One whole message, including its text and HTML bodies (up to 4 MB each).
async function getEmail(sess, id) {
  const { g } = await request(sess, [['Email/get', {
    accountId: sess.accountId, ids: [id],
    properties: ['id', 'threadId', 'mailboxIds', 'keywords', 'from', 'to', 'cc', 'bcc', 'replyTo', 'subject', 'sentAt',
      'receivedAt', 'messageId', 'inReplyTo', 'references', 'htmlBody', 'textBody', 'attachments', 'bodyValues', 'hasAttachment', 'size'],
    bodyProperties: ['partId', 'blobId', 'size', 'name', 'type', 'charset', 'disposition', 'cid'],
    fetchHTMLBodyValues: true, fetchTextBodyValues: true, maxBodyValueBytes: 4 * 1024 * 1024,
  }, 'g']]);
  return g.list[0] || null;
}

// Turn keywords on/off ($seen = read, $flagged = flagged) for several messages.
async function setKeywords(sess, ids, changes) {
  const update = {};
  for (const id of ids) {
    update[id] = {};
    // "keywords/$seen": true sets it; null removes it.
    for (const [k, v] of Object.entries(changes)) update[id]['keywords/' + k] = v ? true : null;
  }
  const { s } = await request(sess, [['Email/set', { accountId: sess.accountId, update }, 's']]);
  check(s, 'Update');
}

// Move messages to one folder, optionally changing keywords too ($junk/$notjunk teach the spam filter).
async function moveTo(sess, ids, mailboxId, keywords) {
  const update = {};
  for (const id of ids) {
    update[id] = { mailboxIds: { [mailboxId]: true } }; // replaces all folders with this one
    for (const [k, v] of Object.entries(keywords || {})) update[id]['keywords/' + k] = v ? true : null;
  }
  const { s } = await request(sess, [['Email/set', { accountId: sess.accountId, update }, 's']]);
  check(s, 'Move');
}

// Delete messages for good.
async function destroy(sess, ids) {
  const { s } = await request(sess, [['Email/set', { accountId: sess.accountId, destroy: ids }, 's']]);
  check(s, 'Delete');
}

// Delete everything in a folder (up to 1000 at a time); returns how many.
async function emptyMailbox(sess, mailboxId) {
  const { q } = await request(sess, [['Email/query', { accountId: sess.accountId, filter: { inMailbox: mailboxId }, limit: 1000 }, 'q']]);
  if (q.ids.length) await destroy(sess, q.ids);
  return q.ids.length;
}

// Every sending identity (a name + address used on outgoing mail, with its signature).
async function identities(sess) {
  const { i } = await request(sess, [['Identity/get', { accountId: sess.accountId, ids: null }, 'i']]);
  return i.list;
}

// The sending identity for `email` (the person's own address if not given),
// created if missing and kept in sync with the display name.
async function identity(sess, displayName, email = sess.email) {
  const id = (await identities(sess)).find((x) => x.email.toLowerCase() === email.toLowerCase());
  if (id) {
    // Update the name if the admin changed it.
    if (displayName && id.name !== displayName) {
      await request(sess, [['Identity/set', { accountId: sess.accountId, update: { [id.id]: { name: displayName } } }, 'u']]);
      id.name = displayName;
    }
    return id;
  }
  const { c } = await request(sess, [['Identity/set', { accountId: sess.accountId, create: { n: { name: displayName || '', email } } }, 'c']]);
  check(c, 'Identity');
  return { id: c.created.n.id, name: displayName, email, textSignature: '' };
}

// Save the plain-text signature added under messages sent from `email`.
async function setSignature(sess, displayName, email, text) {
  const id = await identity(sess, displayName, email);
  const { u } = await request(sess, [['Identity/set', { accountId: sess.accountId, update: { [id.id]: { textSignature: text, htmlSignature: '' } } }, 'u']]);
  check(u, 'Signature');
}

// Parse "Jane <jane@x.com>, bob@y.com" into [{ name, email }, ...].
function addrList(s) {
  return String(s || '').split(/[,;]+/).map((x) => x.trim()).filter(Boolean).map((x) => {
    const m = x.match(/^(.*)<([^>]+)>$/); // "Name <address>" form
    return m ? { name: m[1].trim().replace(/^"|"$/g, '') || null, email: m[2].trim() } : { name: null, email: x };
  });
}

// Build the JMAP Email object for a draft or an outgoing message.
function emailCreate(sess, roles, msg, ident, asDraft) {
  const bodyValues = { t: { value: msg.text || '' } }; // the plain-text body
  const email = {
    mailboxIds: { [roles.drafts]: true },           // starts life in Drafts
    keywords: { $draft: true, $seen: true },        // a draft, already "read"
    from: [{ name: ident.name || null, email: ident.email }],   // the chosen address (own or alias)
    to: addrList(msg.to),
    cc: addrList(msg.cc),
    bcc: addrList(msg.bcc),
    subject: msg.subject || '',
    textBody: [{ partId: 't', type: 'text/plain' }],
    bodyValues,
  };
  // Attachments were uploaded first; here we only refer to them by blob id.
  if (msg.attachments && msg.attachments.length) {
    email.attachments = msg.attachments.map((a) => ({ blobId: a.blobId, type: a.type || 'application/octet-stream', name: a.name, disposition: 'attachment' }));
  }
  // Threading headers for replies.
  if (msg.inReplyTo) email.inReplyTo = [msg.inReplyTo];
  if (msg.references && msg.references.length) email.references = msg.references;
  // A message being sent isn't marked as a draft.
  if (!asDraft) delete email.keywords.$draft;
  return email;
}

// Save (or re-save) a draft; returns the new draft's id. The old copy is replaced.
// `msg.from` picks the address (checked by the caller to be one of theirs).
async function saveDraft(sess, msg, displayName) {
  const roles = await roleMap(sess);
  const ident = await identity(sess, displayName, msg.from || sess.email);
  const { s } = await request(sess, [['Email/set', {
    accountId: sess.accountId,
    create: { d: emailCreate(sess, roles, msg, ident, true) },
    destroy: msg.draftId ? [msg.draftId] : [],
  }, 's']]);
  check(s, 'Save draft');
  return s.created.d.id;
}

// Send a message: create it in Drafts, submit it, and on success move it to Sent.
async function sendEmail(sess, msg, displayName) {
  const roles = await roleMap(sess);
  const ident = await identity(sess, displayName, msg.from || sess.email);
  // Everyone who will receive it.
  const rcpts = [...addrList(msg.to), ...addrList(msg.cc), ...addrList(msg.bcc)];
  if (!rcpts.length) throw new JmapError('Add at least one recipient.');
  // A quick sanity check on each address.
  for (const r of rcpts) if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(r.email)) throw new JmapError(`"${r.email}" doesn't look like an email address.`);
  const { s, sub } = await request(sess, [
    ['Email/set', { accountId: sess.accountId, create: { k: emailCreate(sess, roles, msg, ident, true) } }, 's'],
    ['EmailSubmission/set', {
      accountId: sess.accountId,
      create: { x: { identityId: ident.id, emailId: '#k' } }, // "#k" = the message created just above
      // Once sent: out of Drafts, into Sent, no longer a draft.
      onSuccessUpdateEmail: { '#x': { [`mailboxIds/${roles.drafts}`]: null, [`mailboxIds/${roles.sent}`]: true, 'keywords/$draft': null } },
    }, 'sub'],
  ]);
  check(s, 'Send');
  check(sub, 'Send');
  // Remove the draft this message was written from, if any.
  if (msg.draftId) { try { await destroy(sess, [msg.draftId]); } catch { /* already gone */ } }
  return true;
}

// Upload an attachment; returns { blobId, size, type }.
async function upload(sess, buffer, type) {
  const r = await fetch(`${config.STALWART_URL}/jmap/upload/${sess.accountId}/`, {
    method: 'POST', headers: { Authorization: sess.auth, 'Content-Type': type || 'application/octet-stream' }, body: buffer,
  });
  if (!r.ok) throw new JmapError(`Upload failed (${r.status})`);
  return r.json();
}

// Download an attachment or inline image as a Buffer.
async function download(sess, blobId, name, type) {
  const url = `${config.STALWART_URL}/jmap/download/${sess.accountId}/${encodeURIComponent(blobId)}/${encodeURIComponent(name || 'file')}?accept=${encodeURIComponent(type || 'application/octet-stream')}`;
  const r = await fetch(url, { headers: { Authorization: sess.auth } });
  if (!r.ok) throw new JmapError(`Download failed (${r.status})`);
  return Buffer.from(await r.arrayBuffer());
}

// Change the person's own password (the mail server checks the current one).
async function changePassword(sess, current, next) {
  const { s } = await request(sess, [['x:AccountPassword/set', { update: { singleton: { secret: next, currentSecret: current } } }, 's']], [CORE, STALWART]);
  check(s, 'Password change');
}

// ---------- Separate inboxes for alias addresses ----------
// Mail to an alias with its own inbox is filed into a folder named after the
// alias (e.g. "shop@hl.example.com") by a Sieve mail-filing rule that runs on
// the mail server as each message arrives, so it also works for mail apps.

// Sieve quoted-string: backslashes and quotes escaped.
const sieveStr = (v) => '"' + String(v).replace(/[\\"]/g, (c) => '\\' + c) + '"';

// The rule text for a list of alias addresses that get their own folder.
// `junkName` is the name of the person's Junk folder, so spam still goes there.
function sieveScript(addresses, junkName) {
  const lines = [
    '# Made by WebMail: files mail sent to alias addresses into their own inbox.',
    '# WebMail rewrites this whenever the addresses change.',
    'require ["fileinto", "mailbox", "envelope"];',
    '',
  ];
  if (junkName) {
    // The spam filter marks junk with X-Spam-Status: Yes; leave it in Junk.
    lines.push(`if header :contains "X-Spam-Status" "Yes" { fileinto :create ${sieveStr(junkName)}; stop; }`, '');
  }
  for (const a of addresses) {
    // envelope "to" = the address the message was delivered to (works for mail
    // from other people on this server); X-WebMail-Delivered-To is added by the
    // drop-off for mail arriving from the internet.
    lines.push(`if anyof (envelope :is "to" ${sieveStr(a)}, header :is "X-WebMail-Delivered-To" ${sieveStr(a)}) {`,
      `  fileinto :create ${sieveStr(a)};`, '  stop;', '}');
  }
  return lines.join('\r\n') + '\r\n';
}

const SCRIPT_NAME = 'webmail-aliases'; // the name of our rule on the mail server

// Install (or replace) the filing rule for `addresses` and make sure each
// alias folder exists. With no addresses, our rule is turned off and removed.
// `dropped`: addresses that no longer have their own inbox; their folders are
// removed if empty (a folder with mail in it stays, so nothing is lost).
async function syncAliasInboxes(sess, addresses, dropped = []) {
  const result = await syncRule(sess, addresses);
  await removeEmptyFolders(sess, dropped.filter((a) => !addresses.includes(a)));
  return result;
}
// Remove the top-level folders named `names` that hold no mail (never a
// special folder such as Inbox or Sent).
async function removeEmptyFolders(sess, names) {
  if (!names.length) return [];
  const wanted = names.map((n) => n.toLowerCase());
  const ids = (await mailboxes(sess))
    .filter((b) => !b.parentId && !b.role && b.totalEmails === 0 && wanted.includes(b.name.toLowerCase()))
    .map((b) => b.id);
  if (!ids.length) return [];
  const { d } = await request(sess, [['Mailbox/set', { accountId: sess.accountId, destroy: ids, onDestroyRemoveEmails: false }, 'd']]);
  check(d, 'Remove folder');
  return ids;
}
async function syncRule(sess, addresses) {
  const boxes = await mailboxes(sess);
  // Create missing folders up front, so they show even before mail arrives.
  const missing = addresses.filter((a) => !boxes.find((b) => !b.parentId && b.name.toLowerCase() === a.toLowerCase()));
  if (missing.length) {
    const create = {};
    missing.forEach((a, i) => { create['m' + i] = { name: a, parentId: null }; });
    const { m } = await request(sess, [['Mailbox/set', { accountId: sess.accountId, create }, 'm']]);
    check(m, 'Create folder');
  }
  // Our existing rule, if any.
  const { q } = await request(sess, [['SieveScript/get', { accountId: sess.accountId, ids: null }, 'q']], [CORE, SIEVE]);
  const existing = q.list.find((x) => x.name === SCRIPT_NAME);
  if (!addresses.length) {
    if (existing) {
      // An active script can't be deleted: turn it off first, then delete it.
      const { d } = await request(sess, [['SieveScript/set', { accountId: sess.accountId, onSuccessDeactivateScript: true }, 'x'],
        ['SieveScript/set', { accountId: sess.accountId, destroy: [existing.id] }, 'd']], [CORE, SIEVE]);
      check(d, 'Remove filing rule');
    }
    return 'removed';
  }
  const junk = boxes.find((b) => b.role === 'junk');
  // Upload the rule's text, then create or replace the script and make it the active one.
  const up = await upload(sess, Buffer.from(sieveScript(addresses, junk && junk.name)), 'application/sieve');
  const set = existing
    ? { update: { [existing.id]: { blobId: up.blobId } }, onSuccessActivateScript: existing.id }
    : { create: { s: { name: SCRIPT_NAME, blobId: up.blobId } }, onSuccessActivateScript: '#s' };
  const { r } = await request(sess, [['SieveScript/set', { accountId: sess.accountId, ...set }, 'r']], [CORE, SIEVE]);
  check(r, 'Filing rule');
  return existing ? 'updated' : 'created';
}

module.exports = {
  JmapError, login, mailboxes, roleMap, listEmails, getEmail, setKeywords, moveTo, destroy, emptyMailbox,
  saveDraft, sendEmail, upload, download, changePassword, identity, identities, setSignature, syncAliasInboxes, sieveScript,
};
