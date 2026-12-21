'use strict';
// ============================================================================
// updates.js — over-the-air updates for a home app. Shared by the home apps;
// each keeps its own copy, so each can be installed and run on its own.
//
//  • Checks the app's GitHub releases (the "latest" one) every six hours.
//  • Administrators see "Update available" in the header, and an Updates
//    page (/updates) with the release notes and an "Install" button.
//  • Optionally installs new releases by itself, at night (3–5 a.m. in the
//    app's time zone, TZ).
//
// Installing: the release's code is downloaded from GitHub (HTTPS), checked
// (it must contain this app's server.js), copied over the app's folder and
// VERSION is updated; then the app stops, and the container's restart policy
// starts it again with the new code. The install script in the app's compose
// file only installs its own version when the app has none or an older one,
// so a newer version installed here is kept across restarts.
// ============================================================================
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const CHECK_MS = 6 * 3600e3;          // how often GitHub is asked
const NIGHT = [3, 5];                 // automatic installs between 3 and 5 a.m.

// "1.2.10" → [1, 2, 10]; "1.3.0-rc1" → [1, 3, 0] (with pre = true).
function parse(v) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(-.+)?$/.exec(String(v || '').trim());
  return m ? { n: [Number(m[1]), Number(m[2]), Number(m[3])], pre: Boolean(m[4]) } : null;
}
// > 0 if a is newer than b. A pre-release is older than the release itself.
function compare(a, b) {
  const x = parse(a);
  const y = parse(b);
  if (!x || !y) return x ? 1 : y ? -1 : 0;
  for (let i = 0; i < 3; i++) if (x.n[i] !== y.n[i]) return x.n[i] - y.n[i];
  return (x.pre ? 0 : 1) - (y.pre ? 0 : 1);
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function run(cmd, args, timeout = 10 * 60e3) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(new Error(String(stderr || err.message).trim().split('\n').pop() || 'failed'));
      else resolve(stdout);
    });
  });
}

// Make the updater for one app.
//   repo        "Dalexen/rosings-arcade"
//   appName     "Arcade"
//   dataDir     where updates.json is kept
//   appDir      the app's code folder (holds server.js and VERSION)
//   canRestart  optional: () => '' if the app may restart now, or a reason it shouldn't
//               (Virtual Machines: machines are running)
//   base        optional: where the Updates page is (default /updates)
//   autoDefault optional: install new releases at night unless an administrator
//               turns it off (for apps without administrators, e.g. Speed Test)
function create({ repo, appName, dataDir, appDir = path.join(__dirname, '..'), canRestart = () => '', base = '/updates', autoDefault = false }) {
  const file = path.join(dataDir, 'updates.json');
  let st;
  try { st = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { st = {}; }
  st = { auto: st.auto === undefined ? autoDefault : st.auto === true, checkedAt: st.checkedAt || 0, latest: st.latest || null, last: st.last || null, error: '' };
  let busy = null;      // { version, step, error } while installing
  function save() {
    try {
      fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(file + '.tmp', JSON.stringify(st, null, 1));
      fs.renameSync(file + '.tmp', file);
    } catch (e) { console.error('could not save updates.json:', e.message); }
  }
  const current = () => { try { return fs.readFileSync(path.join(appDir, 'VERSION'), 'utf8').trim() || 'unknown'; } catch { return 'unknown'; } };
  const available = () => Boolean(st.latest && parse(st.latest.version) && compare(st.latest.version, current()) > 0);

  // Ask GitHub for the latest release.
  async function check() {
    try {
      const r = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, {
        headers: { 'User-Agent': `${appName.replace(/[^A-Za-z0-9]/g, '')}-updater`, Accept: 'application/vnd.github+json' },
        signal: AbortSignal.timeout(15000),
      });
      if (!r.ok) throw new Error(`GitHub answered ${r.status}.`);
      const j = await r.json();
      st.latest = {
        version: String(j.tag_name || '').replace(/^v/, ''), name: String(j.name || ''),
        notes: String(j.body || '').slice(0, 6000), url: String(j.html_url || ''), published: j.published_at || '',
      };
      st.error = '';
    } catch (e) { st.error = e.name === 'TimeoutError' ? 'GitHub didn\u2019t answer.' : e.message; }
    st.checkedAt = Date.now();
    save();
  }

  // Download, check and copy in a release, then restart.
  async function install(version) {
    if (busy && !busy.error) throw new Error('An update is already being installed.');
    if (!/^\d+\.\d+\.\d+$/.test(String(version))) throw new Error('That isn\u2019t a release version.');
    const why = canRestart();
    if (why) throw new Error(why);
    busy = { version, step: 'Downloading', error: '' };
    const from = current();
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'update-'));
    try {
      // version is digits and dots only (checked above), and goes in as an argument, not into the script.
      await run('sh', ['-c', 'wget -qO- "$0" | tar xz -C "$1"', `https://github.com/${repo}/archive/refs/tags/v${version}.tar.gz`, tmp]);
      const top = fs.readdirSync(tmp).find((d) => fs.existsSync(path.join(tmp, d, 'app', 'server.js')));
      if (!top) throw new Error('The download doesn\u2019t contain this app.');
      busy.step = 'Installing';
      fs.cpSync(path.join(tmp, top, 'app'), appDir, { recursive: true, force: true });
      fs.writeFileSync(path.join(appDir, 'VERSION'), version + '\n');
      st.last = { from, to: version, at: new Date().toISOString() };
      save();
      busy.step = 'Restarting';
      console.log(`Updated ${appName} from ${from} to ${version}; restarting`);
      // SIGTERM: the app shuts down cleanly; the container starts it again.
      setTimeout(() => process.kill(process.pid, 'SIGTERM'), 1500).unref();
    } catch (e) {
      busy.error = e.message;
      throw e;
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }

  // Every 30 minutes: check GitHub when due; install by itself at night if chosen.
  function tick() {
    if (Date.now() - st.checkedAt > CHECK_MS) { check().then(nightly, () => {}); return; }
    nightly();
  }
  function nightly() {
    const h = new Date().getHours();
    if (st.auto && available() && h >= NIGHT[0] && h < NIGHT[1] && !busy && !canRestart()) {
      install(st.latest.version).catch((e) => console.error('automatic update:', e.message));
    }
  }
  setTimeout(tick, 60e3).unref();
  setInterval(tick, 30 * 60e3).unref();

  // The Updates page (inside the app's sign-in page design).
  function pageHtml(page, token, msg, back) {
    const cur = current();
    const l = st.latest;
    const status = busy && !busy.error
      ? `<div class="cl-note" role="status">${esc(busy.step)} ${esc(appName)} ${esc(busy.version)}&hellip; The app restarts by itself; this page reloads in a few seconds.</div><meta http-equiv="refresh" content="6">`
      : (msg ? `<div class="cl-note ${msg.kind || ''}" role="status">${esc(msg.text)}</div>` : '');
    const notes = l && l.notes ? `<details${available() ? ' open' : ''}><summary>What's new in ${esc(l.version)}</summary><pre class="cl-small" style="white-space:pre-wrap">${esc(l.notes)}</pre></details>` : '';
    const blocked = canRestart();
    return page('Updates', `${status}
<p>This is <b>${esc(appName)} ${esc(cur)}</b>.</p>
${l ? (available()
    ? `<p><b>${esc(appName)} ${esc(l.version)}</b> is available${l.published ? ` (released ${esc(String(l.published).slice(0, 10))})` : ''}.</p>${notes}
${blocked ? `<p class="cl-small cl-muted">${esc(blocked)}</p>` : `<form method="post" action="${base}/install"><input type="hidden" name="csrf" value="${esc(token)}"><input type="hidden" name="version" value="${esc(l.version)}"><p><button class="cl-btn cl-btn-primary" type="submit">Install ${esc(l.version)} now</button></p></form>
<p class="cl-small cl-muted">${esc(appName)} restarts by itself (about a minute); everyone stays signed in.</p>`}`
    : `<p>You have the latest release.</p>${notes}`) : '<p>No release information yet.</p>'}
<p class="cl-small cl-muted">${st.checkedAt ? `Checked GitHub ${esc(new Date(st.checkedAt).toLocaleString('en-US'))}.` : 'Not checked yet.'}${st.error ? ` ${esc(st.error)}` : ''}${st.last ? ` Last update: ${esc(st.last.from)} &rarr; ${esc(st.last.to)} on ${esc(String(st.last.at).slice(0, 10))}.` : ''}</p>
<form method="post" action="${base}/check"><input type="hidden" name="csrf" value="${esc(token)}"><p><button class="cl-btn" type="submit">Check now</button></p></form>
<form method="post" action="${base}/auto"><input type="hidden" name="csrf" value="${esc(token)}">
  <label class="cl-remember"><input type="checkbox" name="auto" value="1"${st.auto ? ' checked' : ''}> Install new releases by themselves, at night (3&ndash;5 a.m.)</label>
  <p><button class="cl-btn" type="submit">Save</button></p>
</form>
<p class="cl-small cl-muted">Releases come from <a href="https://github.com/${esc(repo)}/releases" target="_blank" rel="noopener">github.com/${esc(repo)}</a>.</p>
${back ? `<p><a href="${esc(back)}">&lsaquo; Back to ${esc(appName)}</a></p>` : ''}`, token);
  }

  // Handle the Updates pages for a signed-in administrator. Returns true if answered.
  //   h: current (the signed-in person, with .admin), csrf, csrfOk, readForm,
  //      sendHtml, redirect, page(title, body, token), takeMsg, setMsg,
  //      loginUrl (where to sign in), back (a "Back to the app" link, optional)
  async function handle(req, res, p, h) {
    if (p !== base && !p.startsWith(base + '/')) return false;
    const s = h.current(req);
    if (!s) { h.redirect(res, h.loginUrl || `/login?next=${encodeURIComponent(base)}`); return true; }
    if (!s.admin) { h.sendHtml(res, h.page('Updates', '<p>Only administrators can update this app.</p><p><a href="/">Back</a></p>'), 403); return true; }
    const token = h.csrf(req, res);
    if (req.method === 'GET' && p === base) {
      if (!st.checkedAt || Date.now() - st.checkedAt > 10 * 60e3) await check();
      h.sendHtml(res, pageHtml(h.page, token, h.takeMsg(s), h.back === undefined ? '/' : h.back));
      return true;
    }
    if (req.method !== 'POST') { h.redirect(res, base); return true; }
    const f = await h.readForm(req);
    if (!h.csrfOk(req, f.csrf)) { h.setMsg(s, { text: 'This page expired. Try again.', kind: 'error' }); h.redirect(res, base); return true; }
    if (p === base + '/check') { await check(); h.setMsg(s, st.error ? { text: st.error, kind: 'error' } : { text: available() ? `${appName} ${st.latest.version} is available.` : 'You have the latest release.', kind: 'ok' }); }
    else if (p === base + '/auto') { st.auto = f.auto === '1'; save(); h.setMsg(s, { text: st.auto ? 'New releases will be installed by themselves at night.' : 'Saved. You\u2019ll install new releases yourself.', kind: 'ok' }); }
    else if (p === base + '/install') {
      try { await install(String(f.version || '')); } catch (e) { h.setMsg(s, { text: `The update didn't install: ${e.message}`, kind: 'error' }); }
    }
    h.redirect(res, base);
    return true;
  }

  return { check, install, available, current, handle, get latest() { return st.latest; } };
}

module.exports = { create, compare };
