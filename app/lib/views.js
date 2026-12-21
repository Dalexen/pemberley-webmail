'use strict';
// ============================================================================
// views.js — the HTML for every page, built as template strings.
// Every value that came from a person or the mail server goes through esc()
// so it can't inject HTML. Styling lives in public/classic.css (the shared
// "Classic Live" theme) and public/style.css (parts only WebMail needs).
// "Pemberley" is only this project's codename: it never appears on screen.
// ============================================================================
const { esc } = require('./util');     // HTML escaping
const icons = require('./icons');      // the shared icon set and app logo
const config = require('./config');    // APP_NAME, MAIL_DOMAIN, ZONE

const BRAND = config.APP_NAME;         // e.g. "WebMail"
const DOMAIN = config.MAIL_DOMAIN;     // e.g. "mail.example.com"
const LOGO = icons.logo('pemberley');  // the glossy envelope orb

// The brand shown in headers: logo + name. A two-word name ("Home WebMail")
// shows its second part in a smaller size.
function brandHtml() {
  // Split "Home WebMail" into "Home" and "WebMail" for the two sizes.
  const [first, ...rest] = BRAND.split(' ');
  return `${LOGO}<span>${esc(first)}${rest.length ? ` <small>${esc(rest.join(' '))}</small>` : ''}</span>`;
}

// A whole HTML document around `body`.
function page(title, body, { bodyClass = '', scripts = [] } = {}) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} - ${esc(BRAND)}</title>
<link rel="icon" href="/icon.svg" type="image/svg+xml">
<link rel="stylesheet" href="/classic.css">
<link rel="stylesheet" href="/style.css">
</head>
<body class="${bodyClass}">
${body}
${scripts.map((s) => `<script src="${s}"></script>`).join('\n')}
</body>
</html>`;
}

// A coloured notice box (kind: info, ok, warn, error); nothing if there's no message.
function flash(msg, kind = 'info') {
  if (!msg) return '';
  return `<div class="cl-note ${kind === 'info' ? '' : esc(kind)}" role="status">${esc(msg)}</div>`;
}

// The sign-in style page: sky background, brand, a white card in the middle.
function authShell(title, inner) {
  return page(title, `
<div class="cl-signin-page">
  <div class="cl-signin-brand">${brandHtml()}</div>
  <div class="cl-signin-card">
    <h1>${esc(title)}</h1>
    <div class="cl-box-body">${inner}</div>
  </div>
  <div class="cl-signin-foot">Email for @${esc(DOMAIN)} &middot; ${esc(BRAND)}</div>
</div>`, { scripts: ['/auth.js'] });
}

// The sign-in page.
function loginPage({ error, email = '', csrf, next = '' }) {
  return authShell('Sign in', `
${flash(error, 'error')}
<form method="post" action="/login" autocomplete="on">
  <input type="hidden" name="csrf" value="${esc(csrf)}">
  <input type="hidden" name="next" value="${esc(next)}">
  <label class="cl-field"><span>User name:</span>
    <span class="pm-userfield"><input name="email" type="text" value="${esc(email)}" placeholder="for example: noah" autocomplete="username" autocapitalize="none" spellcheck="false" autofocus required><span class="pm-at" data-domain>@${esc(DOMAIN)}</span></span></label>
  <label class="cl-field"><span>Password:</span>
    <input name="password" type="password" autocomplete="current-password" enterkeyhint="go" required></label>
  <label class="cl-remember"><input type="checkbox" name="remember" value="1"> Remember this computer for 30 days</label>
  <p><button class="cl-btn cl-btn-primary" type="submit">Sign in</button></p>
</form>
<p class="cl-muted cl-small">Forgot your password? Ask your administrator for a new one-time password.</p>`);
}

// "Choose your password" (after a one-time password) or "Change your password".
function changePasswordPage({ error, csrf, forced, email }) {
  return authShell(forced ? 'Choose your password' : 'Change your password', `
${forced ? `<p>You signed in to <strong>${esc(email)}</strong> with a one-time password. Choose a password of your own to continue.</p>` : ''}
${flash(error, 'error')}
<form method="post" action="/change-password" autocomplete="off">
  <input type="hidden" name="csrf" value="${esc(csrf)}">
  ${forced ? '' : '<label class="cl-field"><span>Current password:</span><input name="current" type="password" autocomplete="current-password" required></label>'}
  <label class="cl-field"><span>New password:</span><input name="password" type="password" autocomplete="new-password" minlength="10" required></label>
  <label class="cl-field"><span>Retype new password:</span><input name="confirm" type="password" autocomplete="new-password" minlength="10" required></label>
  <p class="cl-muted cl-small">At least 10 characters, with letters and a number or symbol.</p>
  <p><button class="cl-btn cl-btn-primary" type="submit">Save</button>${forced ? '' : ' <a class="cl-btn" href="/">Cancel</a>'}</p>
</form>`);
}

// The webmail page. Folders, the list and the reading pane are filled in by public/app.js.
function webmailPage({ csrf, email, displayName }) {
  return page('Inbox', `
<div class="cl-app" id="app" data-csrf="${esc(csrf)}" data-email="${esc(email)}" data-name="${esc(displayName)}">
  <header class="cl-header">
    <a class="cl-brand" href="/">${brandHtml()}</a>
    <div class="cl-header-links">
      <span><strong>${esc(displayName || email)}</strong></span>
      <a href="#options" id="optionsLink">Options</a>
      <a href="/change-password">Password</a>
      <form method="post" action="/logout"><input type="hidden" name="csrf" value="${esc(csrf)}"><button type="submit">Sign out</button></form>
    </div>
  </header>
  <div class="cl-toolbar" id="commands" role="toolbar" aria-label="Mail commands"></div>
  <div class="cl-body pm-workspace" id="workspace">
    <nav class="cl-nav">
      <div class="pm-search"><input id="search" class="cl-input" type="search" placeholder="Search email" aria-label="Search email"></div>
      <div class="cl-nav-head">Folders</div>
      <ul id="folderList"></ul>
      <div class="cl-nav-head">Quick views</div>
      <ul id="quickViews">
        <li data-view="unread">${icons.svg('mail')}<span class="cl-name">Unread</span></li>
        <li data-view="flagged">${icons.svg('flag')}<span class="cl-name">Flagged</span></li>
      </ul>
    </nav>
    <section class="pm-list" aria-label="Messages">
      <div class="pm-list-head"><h2 id="listTitle">Inbox</h2><span id="listCount" class="cl-muted"></span></div>
      <ul id="messageList" class="pm-messages" aria-live="polite"></ul>
      <div id="listMore" class="pm-more"></div>
    </section>
    <section class="pm-reader" id="reader"><div class="pm-empty">Select a message to read it here.</div></section>
  </div>
  <footer class="cl-footer"><span>&copy; ${new Date().getFullYear()} ${esc(BRAND)}</span> &middot; <span>@${esc(DOMAIN)}</span></footer>
  <div id="toast" class="cl-toast" hidden></div>
</div>`, { bodyClass: 'pm-mail', scripts: ['/icons.js', '/dialog.js', '/app.js'] });
}

// ---------- Admin ----------

// The admin layout: header, a navigation pane with the four sections, and the content.
function adminShell(title, active, inner, csrf) {
  // One navigation entry; `active` highlights the current section.
  const item = (id, label, icon) => `<a class="cl-item${active === id ? ' active' : ''}" href="/admin/${id}">${icons.svg(icon)}<span class="cl-name">${label}</span></a>`;
  return page(title, `
<div class="cl-app">
  <header class="cl-header">
    <a class="cl-brand" href="/admin">${brandHtml()}</a>
    <span class="pm-badge">Administrator</span>
    <div class="cl-header-links">
      <a href="/">Open webmail</a>
      <form method="post" action="/admin/logout"><input type="hidden" name="csrf" value="${esc(csrf)}"><button type="submit">Sign out</button></form>
    </div>
  </header>
  <div class="cl-body">
    <nav class="cl-nav">
      <div class="cl-nav-head">Manage</div>
      <div class="pm-navlist">
        ${item('users', 'People', 'user')}
        ${item('domains', 'Domains', 'server')}
        ${item('sending', 'Sending', 'sent')}
        ${item('cloudflare', 'Receiving', 'inbox')}
        ${item('status', 'Status', 'server')}
        ${item('updates', 'Updates', 'download')}
      </div>
    </nav>
    <main class="cl-main">${inner}</main>
  </div>
</div>`, { scripts: ['/dialog.js', '/admin.js'] });
}

// First visit to /admin: create the administrator password.
function adminSetupPage({ csrf, error }) {
  return authShell('Set up ' + BRAND, `
<p>Create the administrator password. You'll use it to add and remove people and to change settings.</p>
${flash(error, 'error')}
<form method="post" action="/admin/setup" autocomplete="off">
  <input type="hidden" name="csrf" value="${esc(csrf)}">
  <label class="cl-field"><span>Admin password:</span><input name="password" type="password" autocomplete="new-password" minlength="10" required autofocus></label>
  <label class="cl-field"><span>Retype password:</span><input name="confirm" type="password" autocomplete="new-password" minlength="10" required></label>
  <p><button class="cl-btn cl-btn-primary" type="submit">Create</button></p>
</form>`);
}

// Admin sign-in.
function adminLoginPage({ csrf, error }) {
  return authShell('Administrator sign in', `
${flash(error, 'error')}
<form method="post" action="/admin/login">
  <input type="hidden" name="csrf" value="${esc(csrf)}">
  <label class="cl-field"><span>Admin password:</span><input name="password" type="password" autocomplete="current-password" enterkeyhint="go" required autofocus></label>
  <label class="cl-remember"><input type="checkbox" name="remember" value="1"> Remember this computer for 30 days</label>
  <p><button class="cl-btn cl-btn-primary" type="submit">Sign in</button> <a class="cl-btn" href="/">Go to webmail</a></p>
</form>`);
}

// "Dec 17, 2026"
function fmtDate(iso) {
  if (!iso) return '';
  return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}
// "120 KB", "3.4 MB", "1.20 GB"
function fmtSize(n) {
  if (!n) return '0 KB';
  if (n < 1e6) return Math.max(1, Math.round(n / 1e3)) + ' KB';
  if (n < 1e9) return (n / 1e6).toFixed(1) + ' MB';
  return (n / 1e9).toFixed(2) + ' GB';
}

// The yellow card that shows a new one-time password, once.
function otpCard(otp) {
  if (!otp) return '';
  return `<div class="cl-box pm-otp">
  <div class="cl-box-title">One-time password for ${esc(otp.email)}</div>
  <div class="cl-box-body">
    <div class="pm-otp-value"><code id="otpValue">${esc(otp.password)}</code> <button class="cl-btn cl-btn-small" type="button" data-copy="#otpValue">Copy</button></div>
    <p class="cl-small">Give this to ${esc(otp.displayName)}. It expires ${esc(fmtDate(otp.expires))}. When they sign in they'll be asked to choose their own password. It's only shown this once.</p>
  </div>
</div>`;
}

// The People page: add form + list with reset/remove buttons.
function adminUsersPage({ csrf, users, meta, domains, flashMsg, flashKind, otp, cfReady }) {
  const hidden = `<input type="hidden" name="csrf" value="${esc(csrf)}">`;
  // A person's extra addresses: each with its "own inbox" switch and Remove,
  // then a small form to add another.
  const aliasBlock = (u, m) => {
    const list = (m.aliases || []).map((a) => `<li>
      <code>${esc(a.address)}</code>
      <form method="post" action="/admin/users/${esc(u.name)}/aliases" class="pm-inline">${hidden}
        <input type="hidden" name="action" value="inbox"><input type="hidden" name="address" value="${esc(a.address)}">
        <input type="hidden" name="inbox" value="${a.inbox ? '' : 'on'}">
        <button class="cl-btn cl-btn-small" type="submit" title="${a.inbox ? 'Deliver to the main Inbox instead' : 'Give this address its own inbox folder'}">${a.inbox ? 'Own inbox: on' : 'Own inbox: off'}</button></form>
      <form method="post" action="/admin/users/${esc(u.name)}/aliases" class="pm-inline" data-confirm="Remove ${esc(a.address)}? Mail to it will bounce. Mail already received stays; its folder is removed only if it&#39;s empty.">${hidden}
        <input type="hidden" name="action" value="remove"><input type="hidden" name="address" value="${esc(a.address)}">
        <button class="cl-btn cl-btn-small cl-btn-danger" type="submit">Remove</button></form>
    </li>`).join('');
    return `<details class="pm-aliases"${list ? ' open' : ''}><summary>Extra addresses (${(m.aliases || []).length})</summary>
      ${list ? `<ul>${list}</ul>` : ''}
      <form method="post" action="/admin/users/${esc(u.name)}/aliases" class="pm-alias-add" autocomplete="off">${hidden}
        <input type="hidden" name="action" value="add">
        <input name="local" class="cl-input" required pattern="[a-z0-9][a-z0-9._+\-]{0,40}" placeholder="shop" aria-label="Part before the @">
        <span>@</span><select name="domain" class="cl-input" aria-label="Domain">${domains.map((d) => `<option>${esc(d)}</option>`).join('')}</select>
        <label class="cl-small"><input type="checkbox" name="inbox" checked> Own inbox</label>
        <button class="cl-btn cl-btn-small" type="submit">Add address</button>
      </form></details>`;
  };
  // One table row per person.
  const rows = users.map((u) => {
    const m = meta[u.name] || {};
    // Status pill: waiting for first sign-in (or expired) vs. active.
    const status = m.mustChange
      ? (u.passwordExpires && new Date(u.passwordExpires) < new Date() ? '<span class="cl-pill bad">One-time password expired</span>' : '<span class="cl-pill wait">Waiting for first sign-in</span>')
      : '<span class="cl-pill ok">Active</span>';
    return `<tr id="u-${esc(u.name)}">
  <td>${icons.svg('user')} <strong>${esc(u.displayName)}</strong><br><span class="cl-muted">${esc(u.email)}</span>${aliasBlock(u, m)}</td>
  <td>${status}</td>
  <td class="nowrap">${esc(fmtDate(u.createdAt))}</td>
  <td class="num">${esc(fmtSize(u.usedBytes))}</td>
  <td class="actions">
    <form method="post" action="/admin/users/${esc(u.id)}/reset" data-confirm="Make a new one-time password for ${esc(u.displayName)}? Their current password will stop working.">
      <input type="hidden" name="csrf" value="${esc(csrf)}"><button class="cl-btn cl-btn-small" type="submit">Reset password</button></form>
    <form method="post" action="/admin/users/${esc(u.id)}/delete" data-confirm="Remove ${esc(u.email)}? This permanently deletes the account and all of its email. It can't be undone.">
      <input type="hidden" name="csrf" value="${esc(csrf)}"><button class="cl-btn cl-btn-small cl-btn-danger" type="submit">Remove</button></form>
  </td></tr>`;
  }).join('');
  return adminShell('People', 'users', `
<h1>People</h1>
${flash(flashMsg, flashKind)}
${otpCard(otp)}
${cfReady ? '' : '<div class="cl-note warn">Receiving mail from the internet isn\'t connected yet, so people can only email each other for now. See <a href="/admin/cloudflare">Receiving</a>.</div>'}
<div class="cl-box">
  <h2>Add a person</h2>
  <div class="cl-box-body">
  <form method="post" action="/admin/users" class="cl-grid" autocomplete="off">
    <input type="hidden" name="csrf" value="${esc(csrf)}">
    <label class="cl-field"><span>Name:</span><input name="displayName" required placeholder="Alex Morgan"></label>
    <label class="cl-field"><span>Email address:</span><span class="pm-addr"><input name="username" required pattern="[a-z0-9][a-z0-9._\\-]{0,40}" placeholder="alex" title="Lowercase letters, numbers, dots, dashes and underscores"><em>@${esc(DOMAIN)}</em></span></label>
    <fieldset class="cl-radio cl-wide"><legend class="cl-small"><strong>Password:</strong></legend>
      <label><input type="radio" name="mode" value="otp" checked> Give them a one-time password; they choose their own when they first sign in</label>
      <label><input type="radio" name="mode" value="set"> I'll set their password now</label>
    </fieldset>
    <label class="cl-field pm-set-pw" hidden><span>Password:</span><input name="password" type="password" autocomplete="new-password" minlength="10"></label>
    <div class="cl-wide"><button class="cl-btn cl-btn-primary" type="submit">Add person</button></div>
  </form>
  </div>
</div>
<div class="cl-box">
  <h2>Everyone (${users.length})</h2>
  ${users.length ? `<table class="cl-table"><thead><tr><th>Person</th><th>Status</th><th>Added</th><th class="num">Mailbox</th><th></th></tr></thead><tbody>${rows}</tbody></table>` : '<div class="cl-box-body cl-muted">No one yet. Add the first person above.</div>'}
</div>`, csrf);
}

// The DNS records table with copy buttons, one section per mail domain.
function dnsCard(records) {
  if (!records || !records.length) return '';
  const byDomain = [...new Set(records.map((r) => r.domain || DOMAIN))];
  let i = 0; // a running number for each Copy button's target
  return `<div class="cl-box">
  <h2>DNS records</h2>
  <div class="cl-box-body"><p>"Connect Cloudflare" adds these for you. They only cover the mail domains themselves, so mail on other names (such as ${esc(config.ZONE)} itself) isn't affected.</p></div>
  <table class="cl-table pm-dns"><thead><tr><th>Type</th><th>Name</th><th>Content</th><th></th></tr></thead><tbody>
  ${byDomain.map((d) => `<tr class="pm-group"><th colspan="4">@${esc(d)}</th></tr>` + records.filter((r) => (r.domain || DOMAIN) === d).map((r) => { i += 1; return `<tr><td>${esc(r.type)}</td><td><code>${esc(r.fqdn)}</code></td><td><code class="pm-wrap" id="dns${i}">${esc(r.value)}</code>${r.note ? `<div class="cl-muted cl-small">${esc(r.note)}</div>` : ''}</td><td><button class="cl-btn cl-btn-small" type="button" data-copy="#dns${i}">Copy</button></td></tr>`; }).join('')).join('')}
  </tbody></table>
</div>`;
}

// The Sending page: the smarthost (sending service) settings.
function adminSendingPage({ csrf, relay, hasPassword, flashMsg, flashKind, records }) {
  return adminShell('Sending', 'sending', `
<h1>Sending</h1>
${flash(flashMsg, flashKind)}
<div class="cl-box">
  <h2>Sending service</h2>
  <div class="cl-box-body">
  <p>Many home internet providers block mail servers from sending directly, so WebMail sends mail for outside addresses through a sending service (for example Brevo, Mailgun or SMTP2GO). Mail between people on this server never leaves it. To send from an extra domain, add (verify) that domain at the sending service too.</p>
  <form method="post" action="/admin/sending" class="cl-grid" autocomplete="off">
    <input type="hidden" name="csrf" value="${esc(csrf)}">
    <label class="cl-field"><span>SMTP server:</span><input name="host" value="${esc(relay.host)}" placeholder="smtp-relay.example.com" required></label>
    <label class="cl-field"><span>Port:</span><input name="port" type="number" value="${esc(relay.port || 587)}" required></label>
    <label class="cl-field"><span>Username:</span><input name="username" value="${esc(relay.username)}" required></label>
    <label class="cl-field"><span>Password or SMTP key:</span><input name="password" type="password" autocomplete="off" placeholder="${hasPassword ? 'Saved. Leave blank to keep it' : ''}"></label>
    <div class="cl-wide"><button class="cl-btn cl-btn-primary" type="submit">Save and apply</button></div>
  </form>
  </div>
</div>
${dnsCard(records)}`, csrf);
}

// The Receiving page: Cloudflare token, connect button, per-domain and per-address status.
function adminCloudflarePage({ csrf, cf, hasToken, live, addresses, domains, flashMsg, flashKind }) {
  // A status pill: true = good, false = bad, null = not known yet.
  const pill = (state, okText, waitText, badText) => (state === true ? `<span class="cl-pill ok">${okText}</span>`
    : state === false ? `<span class="cl-pill bad">${badText}</span>` : `<span class="cl-pill wait">${waitText}</span>`);
  const tokenOk = live.token === 'active' ? true : live.token ? false : null; // token status
  const tunnelUp = live.tunnel ? live.tunnel.status === 'healthy' : null; // tunnel connected?
  const steps = (cf.lastSetup && cf.lastSetup.steps) || [];              // last "Connect" results
  // Email Routing per domain.
  const routing = domains.map((d) => {
    const r = live.routing && live.routing[d];
    return `<li><code>${esc(d)}</code> ${pill(r ? (r.noZone ? false : r.enabled) : null, 'On', 'Not checked', r && r.noZone ? 'Token can\'t see its zone' : 'Off')}</li>`;
  }).join('');
  // One row per address: is there a rule sending its mail here?
  const ruleRows = addresses.map((a) => {
    const r = live.rules ? live.rules.find((x) => x.address === a) : null;
    return `<tr><td>${esc(a)}</td><td>${live.rules ? (r ? (r.ok ? '<span class="cl-pill ok">Delivered here</span>' : '<span class="cl-pill bad">Sent somewhere else</span>') : '<span class="cl-pill wait">No rule yet</span>') : '<span class="cl-muted">Connect first</span>'}</td></tr>`;
  }).join('');
  // The zones the token needs: the main one plus each extra domain's parent.
  const zones = [...new Set([config.ZONE, ...domains.filter((d) => d !== DOMAIN).map((d) => d.split('.').slice(-2).join('.'))])];
  return adminShell('Receiving', 'cloudflare', `
<h1>Receiving</h1>
${flash(flashMsg, flashKind)}
${live.error ? flash(live.error, 'warn') : ''}
<div class="cl-box">
  <h2>How mail arrives</h2>
  <div class="cl-box-body"><ol class="pm-steps">
    <li>Someone emails <em>name@${esc(DOMAIN)}</em> (or an extra address). Cloudflare Email Routing receives it.</li>
    <li>A small Cloudflare Worker (<code>${esc(config.WORKER_NAME)}</code>) signs it and passes it through a Cloudflare Tunnel to this server. Only the mail drop-off is reachable that way; webmail stays on your own network.</li>
    <li>WebMail checks the signature and delivers the message to the mailbox.</li>
  </ol></div>
</div>
<div class="cl-box">
  <h2>1. API token ${pill(tokenOk, 'Works', hasToken ? 'Saved' : 'Not added', 'Not accepted')}</h2>
  <div class="cl-box-body">
  <p>In Cloudflare, go to My Profile &rsaquo; API Tokens &rsaquo; Create Token &rsaquo; <em>Custom token</em>, and give it:</p>
  <table class="cl-table pm-perms"><tbody>
    <tr><td>Account</td><td>Workers Scripts</td><td>Edit</td></tr>
    <tr><td>Account</td><td>Cloudflare Tunnel</td><td>Edit</td></tr>
    <tr><td>Zone</td><td>Email Routing Rules</td><td>Edit</td></tr>
    <tr><td>Zone</td><td>DNS</td><td>Edit</td></tr>
    <tr><td>Zone</td><td>Zone</td><td>Read</td></tr>
  </tbody></table>
  <p class="cl-small">Zone Resources: <em>Include &rsaquo; Specific zone</em> for each of: ${zones.map((z) => `<code>${esc(z)}</code>`).join(', ')}. WebMail only changes DNS for the mail domains (${domains.map((d) => `<code>${esc(d)}</code>`).join(', ')}) and <code>${esc(config.INGEST_HOSTNAME)}</code>; it refuses anything else.</p>
  <form method="post" action="/admin/cloudflare" class="cl-grid" autocomplete="off">
    <input type="hidden" name="csrf" value="${esc(csrf)}">
    <label class="cl-field"><span>Paste the token:</span><input name="token" type="password" autocomplete="off" placeholder="${hasToken ? 'Saved. Paste a new one to replace it' : ''}" required></label>
    <div class="cl-wide"><button class="cl-btn cl-btn-primary" type="submit">Save token</button></div>
  </form>
  </div>
</div>
<div class="cl-box">
  <h2>2. Connect ${pill(cf.connected ? true : steps.length ? false : null, 'Connected', 'Not yet', 'Needs attention')}</h2>
  <div class="cl-box-body">
  <p>Turns on Email Routing for each mail domain (never for any other name), sets up the tunnel, uploads the Worker with a new signing key, adds the DNS records and a routing rule for each address. Safe to press again at any time.</p>
  <form method="post" action="/admin/cloudflare/connect"><input type="hidden" name="csrf" value="${esc(csrf)}"><button class="cl-btn cl-btn-primary" type="submit"${hasToken ? '' : ' disabled'}>Connect Cloudflare</button></form>
  <p class="cl-small">Email Routing:</p><ul class="pm-status cl-small">${routing}</ul>
  ${live.tunnel ? `<p class="cl-small">Tunnel: ${pill(tunnelUp, 'Running', 'Starting', esc(live.tunnel.status || 'down'))}</p>` : ''}
  </div>
  ${steps.length ? `<table class="cl-table"><thead><tr><th>Step</th><th>Result</th></tr></thead><tbody>${steps.map((x) => `<tr><td>${esc(x.label)}</td><td>${x.ok ? '<span class="cl-pill ok">OK</span>' : `<span class="cl-pill ${x.optional ? 'wait' : 'bad'}">${x.optional ? 'Skipped' : 'Failed'}</span>`} <span class="cl-small cl-muted">${esc(x.detail)}</span></td></tr>`).join('')}</tbody></table><div class="cl-box-body cl-small cl-muted">Last run ${esc(new Date(cf.lastSetup.at).toLocaleString('en-US'))}</div>` : ''}
</div>
<div class="cl-box">
  <h2>Addresses</h2>
  <div class="cl-box-body"><p>Each address (people and their extra addresses) gets its own routing rule. WebMail adds and removes them for you.</p></div>
  ${addresses.length ? `<table class="cl-table"><thead><tr><th>Address</th><th>Cloudflare</th></tr></thead><tbody>${ruleRows}</tbody></table>` : '<div class="cl-box-body cl-muted">No people yet.</div>'}
</div>`, csrf);
}

// The Domains page: the main domain and the extra domains for alias addresses.
function adminDomainsPage({ csrf, rows, cfReady, flashMsg, flashKind }) {
  const yes = (v, okText, badText) => (v === true ? `<span class="cl-pill ok">${okText}</span>` : v === false ? `<span class="cl-pill bad">${badText}</span>` : '<span class="cl-muted">&ndash;</span>');
  const body = rows.map((r) => `<tr>
  <td><strong>${esc(r.domain)}</strong>${r.main ? ' <span class="cl-small cl-muted">(everyone\'s own address)</span>' : ''}${r.error ? `<div class="cl-small cl-bad">${esc(r.error)}</div>` : ''}</td>
  <td>${yes(r.server, 'Ready', 'Missing')} ${yes(r.dkim, 'Signing key', 'No signing key')}</td>
  <td>${cfReady ? (r.zone === '' ? '<span class="cl-pill bad">Token can\'t see its zone</span>' : `${yes(r.routing, 'Routing on', 'Routing off')} <span class="cl-small cl-muted">${esc(r.zone || '')}</span>`) : '<span class="cl-muted">Not connected</span>'}</td>
  <td class="num">${r.addresses}</td>
  <td class="actions">${r.main || r.fixed ? `<span class="cl-small cl-muted">${r.main ? 'Main domain' : 'From the app settings'}</span>` : `<form method="post" action="/admin/domains" data-confirm="Remove ${esc(r.domain)} from the list?"><input type="hidden" name="csrf" value="${esc(csrf)}"><input type="hidden" name="action" value="remove"><input type="hidden" name="domain" value="${esc(r.domain)}"><button class="cl-btn cl-btn-small cl-btn-danger" type="submit">Remove</button></form>`}</td>
</tr>`).join('');
  return adminShell('Domains', 'domains', `
<h1>Domains</h1>
${flash(flashMsg, flashKind)}
<div class="cl-box">
  <h2>Mail domains</h2>
  <div class="cl-box-body"><p>Everyone's own address is on <code>${esc(DOMAIN)}</code>. Extra domains are for extra addresses (aliases), such as <em>shop@hl.example.com</em>, which people add on the People page or under Options in WebMail. Each can deliver to the main Inbox or to its own inbox folder.</p>
  <p class="cl-small">Use a name that has no other mail service on it (a subdomain such as <code>hl.example.com</code> is ideal). Mail on the main name, for example iCloud mail on <code>example.com</code>, is never changed.</p></div>
  <table class="cl-table"><thead><tr><th>Domain</th><th>Mail server</th><th>Cloudflare</th><th class="num">Addresses</th><th></th></tr></thead><tbody>${body}</tbody></table>
</div>
<div class="cl-box">
  <h2>Add a domain</h2>
  <div class="cl-box-body">
  <form method="post" action="/admin/domains" class="cl-grid" autocomplete="off">
    <input type="hidden" name="csrf" value="${esc(csrf)}"><input type="hidden" name="action" value="add">
    <label class="cl-field"><span>Domain:</span><input name="domain" required placeholder="hl.example.com"></label>
    <div class="cl-wide"><button class="cl-btn cl-btn-primary" type="submit">Add domain</button></div>
  </form>
  <p class="cl-small cl-muted">Then press "Connect Cloudflare" on the Receiving page. If the domain is in a different Cloudflare zone, give WebMail's API token access to that zone first.</p>
  </div>
</div>`, csrf);
}

// The Status page: green/red lights and the activity log.
function adminStatusPage({ csrf, status, log }) {
  // One status line with a coloured light.
  const item = (ok, label, detail) => `<li><span class="cl-dot ${ok ? 'ok' : 'bad'}"></span><strong>${esc(label)}</strong> <span class="cl-muted">${esc(detail || '')}</span></li>`;
  return adminShell('Status', 'status', `
<h1>Status</h1>
<div class="cl-box"><h2>Services</h2><div class="cl-box-body"><ul class="pm-status">
${item(status.mail, 'Mail server', status.mail ? 'Running' : 'Not responding')}
${item(status.relay, 'Sending service', status.relay ? status.relayHost : 'Not set up')}
${item(status.cloudflare, 'Cloudflare', status.cloudflare ? 'Connected' : 'Not set up')}
${item(!status.queueError, 'Outgoing queue', status.queueError || `${status.queued} waiting`)}
</ul></div></div>
<div class="cl-box"><h2>Recent activity</h2>
${log.length ? `<table class="cl-table"><tbody>${log.map((l) => `<tr><td class="cl-muted" style="white-space:nowrap">${esc(new Date(l.at).toLocaleString('en-US'))}</td><td>${esc(l.text)}</td></tr>`).join('')}</tbody></table>` : '<div class="cl-box-body cl-muted">Nothing yet.</div>'}
</div>`, csrf);
}

// A simple message page (errors, not found).
function messagePage(title, html) {
  return authShell(title, html);
}

module.exports = {
  loginPage, changePasswordPage, webmailPage, adminSetupPage, adminLoginPage, adminUsersPage, adminDomainsPage,
  adminSendingPage, adminCloudflarePage, adminStatusPage, messagePage, page, BRAND, adminShell,
};
