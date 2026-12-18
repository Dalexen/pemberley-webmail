/* ===========================================================================
   app.js — the webmail client that runs in the browser. No frameworks: it
   draws the toolbar, folders, message list, reading pane and compose form,
   and talks to the server's /api/... endpoints (see server.js).
   =========================================================================== */
(function () {
  'use strict';
  // The page puts the CSRF token and the person's details on the #app element.
  const root = document.getElementById('app');
  const CSRF = root.dataset.csrf;                                  // sent with every change
  const ME = { email: root.dataset.email, name: root.dataset.name }; // who's signed in
  // Ask a yes/no question in a box on the page (dialog.js); resolves true for yes.
  const ask = (question, options) => window.ClassicDialog.confirm(question, options);

  // Everything the page currently shows.
  const S = {
    mailboxes: [],      // folders from the server
    roles: {},          // role → folder id (inbox, junk, drafts, sent, trash, archive)
    current: null,      // id of the open folder
    view: null,         // "unread" / "flagged" quick view, or null
    search: '',         // search text, or ''
    emails: [],         // messages in the list
    total: 0,           // how many match in total (the list loads 50 at a time)
    selected: new Set(), // ids of ticked messages
    openId: null,       // id of the message in the reading pane
    open: null,         // its details
    composing: null,    // the message being written, or null
    me: { addresses: [{ address: ME.email, main: true, signature: '' }], domains: [] }, // addresses + signatures (from /api/me)
  };

  // ---------- helpers ----------

  // Create an element: h('div', { class: 'x', onclick: fn }, child, 'text', ...).
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;                      // skip unset attributes
      if (k === 'class') el.className = v;                          // class names
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v); // event handlers
      else if (k === 'text') el.textContent = v;                    // text content
      else el.setAttribute(k, v === true ? '' : v);                 // anything else
    }
    // Children: elements as they are, everything else as text (never as HTML).
    for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    return el;
  }
  // Shorthand for document.querySelector.
  const $ = (s) => document.querySelector(s);
  // One of the theme's icons as an element (the SVG text is fixed, from icons.js).
  function icon(name) {
    const span = document.createElement('span');
    span.className = 'pm-ic';
    span.innerHTML = window.ClassicIcons.svg(name);
    return span;
  }

  // Call the server. Adds the CSRF header, sends JSON, turns errors into exceptions,
  // and sends the person to the sign-in page if their session ended.
  async function api(path, opts = {}) {
    const init = { method: opts.method || 'GET', headers: { 'X-CSRF': CSRF } };
    if (opts.json !== undefined) { init.method = opts.method || 'POST'; init.headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(opts.json); }
    if (opts.body) { init.method = 'POST'; init.body = opts.body; Object.assign(init.headers, opts.headers || {}); }
    const r = await fetch(path, init);
    let data = {};
    try { data = await r.json(); } catch { /* not JSON */ }
    if (r.status === 401 || (r.status === 403 && data.redirect)) { location.href = data.redirect || '/login'; throw new Error('Signed out'); }
    if (!r.ok) throw new Error(data.error || `Something went wrong (${r.status})`);
    return data;
  }

  // A short yellow notice at the top, optionally with an Undo button.
  let toastTimer;
  function toast(msg, opts = {}) {
    const t = $('#toast');
    t.replaceChildren(h('span', { text: msg }));
    if (opts.undo) t.append(h('button', { type: 'button', text: 'Undo', onclick: () => { t.hidden = true; opts.undo(); } }));
    t.className = 'cl-toast' + (opts.error ? ' error' : '');
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, opts.error ? 7000 : 5000); // errors stay longer
  }
  // Show an error from a failed call.
  const fail = (e) => toast(e.message || String(e), { error: true });

  // Dates the way the era's webmail showed them: time today, weekday this week, else the date.
  function fmtDate(iso, long) {
    const d = new Date(iso);
    const now = new Date();
    if (long) return d.toLocaleString('en-US', { weekday: 'short', month: 'numeric', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
    if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
    if ((now - d) / 864e5 < 6) return d.toLocaleDateString('en-US', { weekday: 'short' });
    return d.toLocaleDateString('en-US', { month: 'numeric', day: 'numeric', year: 'numeric' });
  }
  // "512 B", "14 KB", "2.3 MB"
  function fmtSize(n) {
    if (n < 1024) return n + ' B';
    if (n < 1048576) return Math.round(n / 1024) + ' KB';
    return (n / 1048576).toFixed(1) + ' MB';
  }
  // The first sender's name (or address).
  const who = (a) => (a && a[0] ? (a[0].name || a[0].email) : '(no sender)');
  // A list of addresses as "Name <address>, ...".
  const addrText = (list) => (list || []).map((a) => (a.name ? `${a.name} <${a.email}>` : a.email)).join(', ');
  // Friendly names and icons for the special folders.
  const FOLDER = {
    inbox: ['Inbox', 'inbox'], junk: ['Junk', 'junk'], drafts: ['Drafts', 'drafts'],
    sent: ['Sent', 'sent'], trash: ['Deleted', 'trash'], archive: ['Archive', 'archive'],
  };
  const mbName = (mb) => (FOLDER[mb.role] ? FOLDER[mb.role][0] : mb.name);
  // Alias addresses with their own inbox get a folder named after the address; show it with the inbox icon.
  const isAliasInbox = (mb) => !mb.role && S.me.addresses.some((a) => !a.main && a.inbox && a.address === String(mb.name).toLowerCase());
  const mbIcon = (mb) => (FOLDER[mb.role] ? FOLDER[mb.role][1] : isAliasInbox(mb) ? 'inbox' : 'folder');
  // True if the open folder is the one with this role (and no search/quick view is active).
  const inRole = (role) => S.current && S.roles[role] === S.current && !S.view && !S.search;
  // The workspace element (the area below the toolbar).
  const ws = () => $('#workspace');

  // ---------- folders ----------

  // Fetch the person's addresses and signatures.
  async function loadMe() {
    S.me = await api('/api/me');
  }
  // Fetch folders and counts, then redraw them.
  async function loadMailboxes() {
    const { mailboxes } = await api('/api/mailboxes');
    S.mailboxes = mailboxes;
    S.roles = {};
    for (const mb of mailboxes) if (mb.role) S.roles[mb.role] = mb.id;
    // First load: open the Inbox.
    if (!S.current && !S.view) S.current = S.roles.inbox || (mailboxes[0] && mailboxes[0].id);
    renderFolders();
  }

  // Draw the folder list (icon, name, unread count) with drag-and-drop targets.
  function renderFolders() {
    $('#folderList').replaceChildren(...S.mailboxes.map((mb) => {
      // Drafts shows how many there are; other folders show unread.
      const count = mb.role === 'drafts' ? mb.totalEmails : mb.unreadEmails;
      const li = h('li', { class: !S.view && !S.search && S.current === mb.id ? 'active' : '', 'data-id': mb.id, title: mbName(mb) },
        icon(mbIcon(mb)),
        h('span', { class: 'cl-name', text: mbName(mb) }),
        count ? h('span', { class: 'cl-count', text: `(${count})` }) : null);
      // Click: open this folder.
      li.addEventListener('click', () => { S.view = null; S.search = ''; $('#search').value = ''; S.current = mb.id; openFolder(); });
      // Drag messages onto a folder to move them there.
      li.addEventListener('dragover', (e) => { e.preventDefault(); li.classList.add('drop-target'); });
      li.addEventListener('dragleave', () => li.classList.remove('drop-target'));
      li.addEventListener('drop', (e) => {
        e.preventDefault(); li.classList.remove('drop-target');
        const ids = JSON.parse(e.dataTransfer.getData('application/x-pemberley') || '[]');
        if (ids.length && mb.id !== S.current) act('move', ids, { mailboxId: mb.id, label: `Moved to ${mbName(mb)}` });
      });
      return li;
    }));
    // Highlight the active quick view.
    for (const li of document.querySelectorAll('#quickViews li')) li.classList.toggle('active', S.view === li.dataset.view);
    // Unread count in the browser tab title, like "(3) Pemberley WebMail".
    const inbox = S.mailboxes.find((m) => m.role === 'inbox');
    document.title = (inbox && inbox.unreadEmails ? `(${inbox.unreadEmails}) ` : '') + 'Inbox - WebMail';
  }

  // ---------- toolbar ----------

  // One toolbar button.
  function tool(label, iconName, onclick, opts = {}) {
    return h('button', { class: 'cl-tool' + (opts.cls ? ' ' + opts.cls : ''), type: 'button', disabled: opts.disabled, onclick, title: opts.title || label },
      iconName ? icon(iconName) : null, h('span', { class: 'cl-label', text: label }));
  }
  // A thin divider between groups of buttons.
  const sep = () => h('span', { class: 'cl-sep' });
  // Which messages the buttons act on: the ticked ones, else the open one.
  function targets() {
    if (S.selected.size) return [...S.selected];
    return S.openId ? [S.openId] : [];
  }
  // Draw the toolbar for what's on screen.
  function renderCommands() {
    const bar = $('#commands');
    // While writing a message, the toolbar holds the compose commands.
    if (S.composing) {
      bar.replaceChildren(
        tool('Send', 'sent', send, { cls: 'cl-strong' }),
        tool('Save draft', 'drafts', () => saveDraft(true)),
        tool('Attach', 'attach', () => S.composing.pick()),
        sep(),
        tool('Cancel', 'delete', discard),
      );
      return;
    }
    const ids = targets();
    const none = ids.length === 0; // nothing selected → most buttons are greyed out
    const items = [tool('New', 'new', () => compose({}), { cls: 'cl-strong' }), sep()];
    // Reply / Reply all / Forward when a message is open.
    if (S.open) {
      items.push(tool('Reply', 'reply', () => reply(S.open, false)), tool('Reply all', 'replyall', () => reply(S.open, true)), tool('Forward', 'forward', () => forward(S.open)), sep());
    }
    items.push(tool('Delete', 'delete', () => act('delete', ids, { label: inRole('trash') ? 'Deleted forever' : 'Deleted' }), { disabled: none }));
    if (inRole('junk')) items.push(tool('Not junk', 'ok', () => act('notjunk', ids, { label: 'Moved to Inbox' }), { disabled: none }));
    else items.push(tool('Junk', 'junk', () => act('junk', ids, { label: 'Moved to Junk' }), { disabled: none }));
    if (S.roles.archive && !inRole('archive')) items.push(tool('Archive', 'archive', () => act('archive', ids, { label: 'Archived' }), { disabled: none }));
    if (inRole('trash') || inRole('junk')) items.push(tool('Empty folder', 'trash', emptyFolder, { disabled: !S.emails.length }));
    items.push(sep());
    // "Mark as read" if any target is unread, else "Mark as unread".
    const anyUnread = ids.some((id) => { const m = S.emails.find((x) => x.id === id); return m && !(m.keywords || {}).$seen; });
    items.push(tool(anyUnread ? 'Mark as read' : 'Mark as unread', anyUnread ? 'mailOpen' : 'mail', () => act(anyUnread ? 'read' : 'unread', ids), { disabled: none }));
    items.push(tool('Move to', 'folder', (e) => moveMenu(e.currentTarget, ids), { disabled: none, cls: 'cl-caret' }));
    items.push(h('span', { class: 'cl-spacer' }), tool('Refresh', 'refresh', () => refresh().then(() => toast('Up to date'))));
    bar.replaceChildren(...items);
  }

  // The "Move to" drop-down menu of folders.
  function moveMenu(anchor, ids) {
    closeMenus();
    const r = anchor.getBoundingClientRect();
    const menu = h('div', { class: 'cl-menu', style: `left:${r.left}px;top:${r.bottom + 2}px` },
      ...S.mailboxes.filter((mb) => mb.id !== S.current && mb.role !== 'drafts').map((mb) =>
        h('button', { type: 'button', onclick: () => { closeMenus(); act('move', ids, { mailboxId: mb.id, label: `Moved to ${mbName(mb)}` }); } }, icon(mbIcon(mb)), ' ', mbName(mb))));
    document.body.append(menu);
    // A click anywhere else closes it.
    setTimeout(() => document.addEventListener('click', closeMenus, { once: true }), 0);
  }
  function closeMenus() { for (const d of document.querySelectorAll('.cl-menu')) d.remove(); }

  // ---------- actions ----------

  // Apply an action (delete, junk, move, read, flag...) to messages, then refresh.
  async function act(action, ids, opts = {}) {
    if (!ids.length) return;
    const from = S.current;
    // These actions take messages out of the current folder.
    const leaves = ['delete', 'archive', 'junk', 'notjunk', 'move'].includes(action);
    try {
      await api('/api/action', { json: { action, ids, mailboxId: opts.mailboxId, fromMailbox: S.view || S.search ? null : from } });
    } catch (e) { return fail(e); }
    if (leaves) {
      if (ids.includes(S.openId)) closeReader();
      S.selected.clear();
      // Offer Undo (move them back), except for permanent deletes.
      const canUndo = from && !S.view && !S.search && !(action === 'delete' && inRole('trash'));
      if (opts.label) toast(`${opts.label}${ids.length > 1 ? ` (${ids.length})` : ''}`, canUndo ? { undo: () => act('move', ids, { mailboxId: from, label: 'Moved back' }) } : {});
    } else if (opts.label) toast(opts.label);
    await refresh();
  }

  // Empty Deleted or Junk, after asking.
  async function emptyFolder() {
    const mb = S.mailboxes.find((m) => m.id === S.current);
    if (!(await ask(`Permanently delete everything in ${mbName(mb)}? This can't be undone.`, { ok: 'Delete forever', danger: true }))) return;
    try {
      const r = await api('/api/empty', { json: { mailboxId: S.current } });
      toast(`Deleted ${r.deleted} message${r.deleted === 1 ? '' : 's'} forever`);
      closeReader();
      await refresh();
    } catch (e) { fail(e); }
  }

  // ---------- message list ----------

  // The /api/messages address for the current folder / view / search, from position `pos`.
  function listUrl(pos) {
    const q = new URLSearchParams();
    if (S.search) q.set('q', S.search);
    else if (S.view) q.set('view', S.view);
    else q.set('mailbox', S.current);
    q.set('pos', pos || 0);
    return '/api/messages?' + q;
  }

  // Open the current folder from the top.
  async function openFolder() {
    if (S.composing && !(await leaveCompose())) return;
    S.selected.clear();
    closeReader();
    S.emails = [];
    renderFolders();
    $('#messageList').replaceChildren(h('li', { class: 'pm-list-empty', text: 'Loading…' }));
    await loadList(false);
  }

  // Load the first page; `keep` keeps ticks on messages that are still there.
  async function loadList(keep) {
    try {
      const data = await api(listUrl(0));
      S.emails = data.emails;
      S.total = data.total;
      if (keep) for (const id of [...S.selected]) if (!S.emails.find((m) => m.id === id)) S.selected.delete(id);
      renderList();
    } catch (e) { fail(e); }
  }

  // "Show more": load the next 50.
  async function loadMore() {
    try {
      const data = await api(listUrl(S.emails.length));
      S.emails = S.emails.concat(data.emails);
      S.total = data.total;
      renderList();
    } catch (e) { fail(e); }
  }

  // The heading above the list.
  function listTitle() {
    if (S.search) return `Search results for "${S.search}"`;
    if (S.view === 'unread') return 'Unread messages';
    if (S.view === 'flagged') return 'Flagged messages';
    const mb = S.mailboxes.find((m) => m.id === S.current);
    return mb ? mbName(mb) : 'Mail';
  }

  // Draw the message list.
  function renderList() {
    $('#listTitle').textContent = listTitle();
    $('#listCount').textContent = S.total ? `${S.total} message${S.total === 1 ? '' : 's'}` : '';
    const ul = $('#messageList');
    if (!S.emails.length) {
      ul.replaceChildren(h('li', { class: 'pm-list-empty', text: S.search ? 'No messages matched your search.' : 'There are no messages in this folder.' }));
    } else {
      // In Sent and Drafts, show who it's to instead of who it's from.
      const showTo = inRole('sent') || inRole('drafts');
      ul.replaceChildren(...S.emails.map((m) => {
        const kw = m.keywords || {};
        // The tick box (selecting without opening).
        const check = h('input', { type: 'checkbox', class: 'pm-check', 'aria-label': 'Select', checked: S.selected.has(m.id) });
        check.addEventListener('click', (e) => {
          e.stopPropagation();
          if (check.checked) S.selected.add(m.id); else S.selected.delete(m.id);
          li.classList.toggle('selected', check.checked || m.id === S.openId);
          renderCommands();
        });
        // The little flag at the end of the row.
        const flag = h('button', { type: 'button', class: 'pm-flag' + (kw.$flagged ? ' on' : ''), title: kw.$flagged ? 'Clear flag' : 'Flag' }, icon(kw.$flagged ? 'flag' : 'flagOff'));
        flag.addEventListener('click', (e) => { e.stopPropagation(); act(kw.$flagged ? 'unflag' : 'flag', [m.id]); });
        // The row: tick, envelope (closed = unread), sender, date, subject + preview, icons.
        const li = h('li', { class: 'pm-msg' + (kw.$seen ? '' : ' unread') + (S.selected.has(m.id) || m.id === S.openId ? ' selected' : ''), draggable: 'true', 'data-id': m.id },
          check,
          icon(kw.$seen ? 'mailOpen' : 'mail'),
          h('span', { class: 'pm-from', text: showTo ? (m.to && m.to[0] ? (m.to[0].name || m.to[0].email) : '(no recipients)') : (kw.$draft ? '[Draft] ' : '') + who(m.from) }),
          h('span', { class: 'pm-date', text: fmtDate(m.receivedAt) }),
          h('span', { class: 'pm-subj' }, h('b', { text: m.subject || '(no subject)' }), m.preview ? h('span', { class: 'pm-prev', text: ' - ' + m.preview }) : null),
          h('span', { class: 'pm-icons' }, m.hasAttachment ? icon('attach') : null, flag));
        // Click: open it (drafts open in the compose form).
        li.addEventListener('click', () => {
          if (kw.$draft || inRole('drafts')) return openDraft(m.id);
          openMessage(m.id);
        });
        // Dragging carries the ids of the ticked messages (or just this one).
        li.addEventListener('dragstart', (e) => {
          const ids = S.selected.has(m.id) ? [...S.selected] : [m.id];
          e.dataTransfer.setData('application/x-pemberley', JSON.stringify(ids));
          e.dataTransfer.effectAllowed = 'move';
        });
        return li;
      }));
    }
    // "Show more" when there are more than are loaded.
    $('#listMore').replaceChildren(S.emails.length < S.total ? h('button', { class: 'cl-btn', type: 'button', text: 'Show more messages', onclick: loadMore }) : '');
    renderCommands();
  }

  // ---------- reading pane ----------

  // Empty the reading pane.
  function closeReader() {
    S.openId = null; S.open = null;
    if (!S.composing) $('#reader').replaceChildren(h('div', { class: 'pm-empty', text: 'Select a message to read it here.' }));
    ws().classList.remove('reading');
    renderCommands();
  }

  // Open a message in the reading pane.
  async function openMessage(id) {
    if (S.composing && !(await leaveCompose())) return;
    S.openId = id;
    for (const li of document.querySelectorAll('.pm-msg')) li.classList.toggle('selected', li.dataset.id === id || S.selected.has(li.dataset.id));
    ws().classList.add('reading'); // on small screens the reader replaces the list
    $('#reader').replaceChildren(h('div', { class: 'pm-empty', text: 'Loading…' }));
    let m;
    try { m = await api('/api/message/' + id); } catch (e) { return fail(e); }
    if (S.openId !== id) return; // they clicked something else meanwhile
    S.open = m;
    // It's read now: update the row and the folder counts.
    const row = S.emails.find((x) => x.id === id);
    if (row && !(row.keywords || {}).$seen) {
      row.keywords = { ...(row.keywords || {}), $seen: true };
      renderList();
      loadMailboxes().catch(() => {});
    }
    renderReader(false);
  }

  // Draw the open message: header, picture notice, attachments, then the body frame.
  function renderReader(allowImages) {
    const m = S.open;
    const from = (m.from && m.from[0]) || { email: '' };
    const parts = [h('div', { class: 'pm-read-head' },
      // "Back" link, shown only on narrow screens where the list is hidden while reading.
      h('a', { href: '#', class: 'pm-back', onclick: (e) => { e.preventDefault(); closeReader(); }, text: '« Back to ' + listTitle() }),
      h('h1', { class: 'pm-read-subj', text: m.subject || '(no subject)' }),
      h('table', { class: 'pm-read-meta' }, h('tbody', {},
        h('tr', {}, h('th', { text: 'From:' }), h('td', {}, h('b', { text: from.name || from.email }), from.name ? ` (${from.email})` : '')),
        h('tr', {}, h('th', { text: 'Sent:' }), h('td', { text: fmtDate(m.sentAt || m.receivedAt, true) })),
        h('tr', {}, h('th', { text: 'To:' }), h('td', { text: addrText(m.to) })),
        m.cc && m.cc.length ? h('tr', {}, h('th', { text: 'Cc:' }), h('td', { text: addrText(m.cc) })) : null)))];
    // Pictures from the internet are blocked until asked for (they can track opens).
    if (m.remoteImages && !allowImages) {
      parts.push(h('div', { class: 'cl-note' }, 'Some pictures have been blocked to help protect your privacy. ',
        h('a', { href: '#', onclick: (e) => { e.preventDefault(); renderReader(true); }, text: 'Show content' })));
    }
    // Attachments as download links.
    if (m.attachments && m.attachments.length) {
      parts.push(h('div', { class: 'pm-atts' }, ...m.attachments.map((a) =>
        h('a', { class: 'pm-att', href: `/api/blob/${encodeURIComponent(a.blobId)}?name=${encodeURIComponent(a.name || 'attachment')}&type=${encodeURIComponent(a.type || '')}`, download: a.name || 'attachment' },
          icon('attach'), h('span', { text: a.name || 'attachment' }), h('span', { class: 'cl-muted', text: ` (${fmtSize(a.size || 0)})` })))));
    }
    // The body, in a sandboxed frame (no scripts, separate from this page).
    parts.push(h('iframe', {
      class: 'pm-body-frame', title: 'Message', referrerpolicy: 'no-referrer',
      sandbox: 'allow-popups allow-popups-to-escape-sandbox',
      src: `/api/message/${encodeURIComponent(m.id)}/body${allowImages ? '?images=1' : ''}`,
    }));
    $('#reader').replaceChildren(...parts);
    renderCommands();
  }

  // ---------- compose ----------

  // HTML → plain text, for quoting in replies.
  function htmlToText(s) {
    if (!/<[a-z][\s\S]*>/i.test(s)) return s; // already plain
    const doc = new DOMParser().parseFromString(s, 'text/html'); // parsing only; nothing runs
    for (const br of doc.querySelectorAll('br')) br.replaceWith('\n');
    for (const b of doc.querySelectorAll('p,div,tr,li,h1,h2,h3')) b.append('\n');
    return (doc.body.textContent || '').replace(/\n{3,}/g, '\n\n').trim();
  }
  // The quoted original under a reply, in the classic "From/Sent/To/Subject" style.
  function quote(m) {
    return `\n\n\n________________________________\nFrom: ${addrText(m.from)}\nSent: ${fmtDate(m.sentAt || m.receivedAt, true)}\nTo: ${addrText(m.to)}\nSubject: ${m.subject || ''}\n\n` + htmlToText(m.textForReply || '');
  }
  // Threading headers so replies group with the original.
  function refs(m) {
    const ids = m.messageId || [];
    return { inReplyTo: ids[0], references: (m.references || []).concat(ids) };
  }
  // Reply (to the sender) or Reply all (everyone except me).
  function reply(m, all) {
    const mine = S.me.addresses.map((a) => a.address);             // all of my addresses
    const replyTo = (m.replyTo && m.replyTo.length ? m.replyTo : m.from) || [];
    let cc = '';
    if (all) {
      const seen = new Set(replyTo.map((a) => a.email.toLowerCase()).concat(mine)); // skip duplicates and me
      cc = addrText([...(m.to || []), ...(m.cc || [])].filter((a) => !seen.has(a.email.toLowerCase()) && seen.add(a.email.toLowerCase())));
    }
    const subj = /^re:/i.test(m.subject || '') ? m.subject : 'RE: ' + (m.subject || '');
    compose({ to: addrText(replyTo), cc, subject: subj, text: quote(m), from: myAddressIn(m), ...refs(m) });
  }
  // Forward with the original's attachments.
  function forward(m) {
    const subj = /^fw(d)?:/i.test(m.subject || '') ? m.subject : 'FW: ' + (m.subject || '');
    compose({ subject: subj, text: quote(m), from: myAddressIn(m), attachments: (m.attachments || []).map((a) => ({ blobId: a.blobId, name: a.name || 'attachment', type: a.type, size: a.size })) });
  }
  // Which of my addresses a message was sent to (so the reply comes from the same one).
  function myAddressIn(m) {
    const mine = new Set(S.me.addresses.map((a) => a.address));
    const hit = [...(m.to || []), ...(m.cc || [])].find((a) => mine.has(String(a.email).toLowerCase()));
    return hit ? hit.email.toLowerCase() : ME.email;
  }
  // The signature block for an address ("" if it has none). "-- " on its own
  // line is the usual signature separator that mail apps recognise.
  function sigBlock(address) {
    const a = S.me.addresses.find((x) => x.address === address);
    return a && a.signature ? '\n\n-- \n' + a.signature : '';
  }

  // Open a saved draft in the compose form.
  async function openDraft(id) {
    if (S.composing && !(await leaveCompose())) return;
    let m;
    try { m = await api('/api/message/' + id); } catch (e) { return fail(e); }
    compose({
      to: addrText(m.to), cc: addrText(m.cc), bcc: addrText(m.bcc), subject: m.subject || '', text: htmlToText(m.textForReply || ''),
      attachments: (m.attachments || []).map((a) => ({ blobId: a.blobId, name: a.name || 'attachment', type: a.type, size: a.size })),
      inReplyTo: m.inReplyTo && m.inReplyTo[0], references: m.references, draftId: id,
      from: m.from && m.from[0] ? m.from[0].email.toLowerCase() : ME.email, keepText: true,
    });
  }

  // Show the compose form (full width, like the classic "New message" page).
  function compose(init) {
    S.openId = null; S.open = null;
    const addrs = S.me.addresses.map((a) => a.address);
    const from = addrs.includes(init.from) ? init.from : ME.email;
    const c = S.composing = { attachments: init.attachments || [], draftId: init.draftId || null, inReplyTo: init.inReplyTo, references: init.references, dirty: false, from, sig: '' };
    ws().classList.add('composing');
    // One "Label: [input]" row.
    const field = (label, name, value, extra) => h('tr', {}, h('th', {}, h('label', { for: 'c_' + name, text: label })),
      h('td', {}, h('input', { id: 'c_' + name, name, value: value || '', autocomplete: 'off', class: 'cl-input' }), extra || null));
    const showCc = Boolean(init.cc || init.bcc);
    const ccRow = field('Cc:', 'cc', init.cc);
    const bccRow = field('Bcc:', 'bcc', init.bcc);
    ccRow.hidden = bccRow.hidden = !showCc;
    // "Show Cc & Bcc" link.
    const ccToggle = h('a', { href: '#', class: 'pm-cc-toggle', text: 'Show Cc & Bcc', hidden: showCc, onclick: (e) => { e.preventDefault(); ccRow.hidden = bccRow.hidden = false; ccToggle.hidden = true; } });
    // Hidden file picker for attachments.
    const fileInput = h('input', { type: 'file', multiple: true, hidden: true });
    fileInput.addEventListener('change', () => { for (const f of fileInput.files) uploadFile(f); fileInput.value = ''; });
    c.pick = () => fileInput.click();
    const atts = h('div', { class: 'pm-compose-atts' });
    const body = h('textarea', { id: 'c_text', class: 'pm-compose-text', 'aria-label': 'Message' });
    // The signature goes above any quoted message (a saved draft already has it).
    c.sig = init.keepText ? '' : sigBlock(from);
    body.value = c.sig ? (init.text ? c.sig + init.text : c.sig) : (init.text || '');
    // "From": a list to choose from when they have extra addresses.
    const fromCell = addrs.length > 1
      ? h('select', { id: 'c_from', class: 'cl-input', 'aria-label': 'From', onchange: (e) => {
        // Swap the signature for the new address's one, if the old one is still there untouched.
        const next = sigBlock(e.target.value);
        if (c.sig && body.value.includes(c.sig)) body.value = body.value.replace(c.sig, next);
        else if (!c.sig && next) body.value = next + body.value;
        c.sig = next; c.from = e.target.value; c.dirty = true;
      } }, ...addrs.map((a) => h('option', { value: a, selected: a === from, text: `${ME.name} <${a}>` })))
      : `${ME.name} <${ME.email}>`;
    const wrap = h('div', { class: 'pm-compose' },
      h('div', { class: 'pm-compose-title', text: init.draftId ? 'Draft' : 'New message' }),
      h('table', { class: 'pm-compose-fields' }, h('tbody', {},
        h('tr', {}, h('th', {}, h('label', { for: 'c_from', text: 'From:' })), h('td', {}, fromCell)),
        field('To:', 'to', init.to, ccToggle), ccRow, bccRow, field('Subject:', 'subject', init.subject))),
      h('div', { class: 'pm-insert' }, 'Insert: ', h('a', { href: '#', onclick: (e) => { e.preventDefault(); c.pick(); }, text: 'Attachments' })),
      atts, body, fileInput);
    $('#reader').replaceChildren(wrap);
    wrap.addEventListener('input', () => { c.dirty = true; }); // remember there are unsaved changes
    // Draw the attachment chips.
    c.renderAtts = () => atts.replaceChildren(...c.attachments.map((a, i) => h('span', { class: 'pm-att' }, icon('attach'), a.name,
      h('span', { class: 'cl-muted', text: a.uploading ? ' (uploading…)' : ` (${fmtSize(a.size || 0)})` }),
      h('button', { type: 'button', class: 'pm-x', title: 'Remove', text: '×', onclick: () => { c.attachments.splice(i, 1); c.dirty = true; c.renderAtts(); } }))));
    c.renderAtts();
    renderCommands();
    // Put the cursor in To (new message) or at the top of the body (reply).
    (init.to ? body : $('#c_to')).focus();
    if (init.to) body.setSelectionRange(0, 0);

    // Upload one file and add it to the message.
    async function uploadFile(file) {
      if (file.size > 20 * 1024 * 1024) return toast(`${file.name} is larger than 20 MB.`, { error: true });
      const a = { name: file.name, size: file.size, type: file.type || 'application/octet-stream', uploading: true };
      c.attachments.push(a); c.dirty = true; c.renderAtts();
      try {
        const r = await api('/api/upload', { body: file, headers: { 'Content-Type': a.type, 'X-Filename': encodeURIComponent(file.name) } });
        Object.assign(a, { blobId: r.blobId, uploading: false });
      } catch (e) { c.attachments.splice(c.attachments.indexOf(a), 1); fail(e); }
      c.renderAtts();
    }
  }

  // Everything in the compose form, ready to send to the server.
  function composeData() {
    const c = S.composing;
    return {
      to: $('#c_to').value, cc: $('#c_cc').value, bcc: $('#c_bcc').value, subject: $('#c_subject').value, text: $('#c_text').value,
      attachments: c.attachments.filter((a) => a.blobId).map((a) => ({ blobId: a.blobId, name: a.name, type: a.type })),
      inReplyTo: c.inReplyTo, references: c.references, draftId: c.draftId, from: c.from,
    };
  }

  // Close the compose form and go back to the list.
  function endCompose() {
    S.composing = null;
    ws().classList.remove('composing');
    closeReader();
  }

  // Send the message.
  async function send() {
    const c = S.composing;
    if (c.attachments.some((a) => a.uploading)) return toast('Wait for attachments to finish uploading.');
    const data = composeData();
    if (!data.to.trim() && !data.cc.trim() && !data.bcc.trim()) return toast('Add at least one recipient.', { error: true });
    if (!data.subject.trim() && !(await ask('Send this message without a subject?', { ok: 'Send' }))) return;
    toast('Sending…');
    try {
      await api('/api/send', { json: data });
      endCompose();
      toast('Your message has been sent.');
      await refresh();
    } catch (e) { fail(e); }
  }

  // Save as a draft; returns true on success.
  async function saveDraft(announce) {
    const c = S.composing;
    try {
      const r = await api('/api/draft', { json: composeData() });
      c.draftId = r.id; c.dirty = false;
      if (announce) toast('Draft saved');
      loadMailboxes().catch(() => {});
      return true;
    } catch (e) { fail(e); return false; }
  }

  // Cancel: throw the message away (and its saved draft, if they agree).
  async function discard() {
    const c = S.composing;
    if (c.dirty && !(await ask('Discard this message?', { ok: 'Discard', danger: true }))) return;
    if (c.draftId && !(await ask('Delete the saved draft too?', { ok: 'Delete draft', cancel: 'Keep draft', danger: true }))) { endCompose(); return refresh(); }
    if (c.draftId) await api('/api/action', { json: { action: 'delete', ids: [c.draftId] } }).catch(() => {});
    endCompose();
    refresh();
  }

  // Leaving the compose form for something else: offer to save first.
  async function leaveCompose() {
    const c = S.composing;
    if (c.dirty) {
      if (await ask('Save this message as a draft before leaving?', { ok: 'Save draft', cancel: 'Don\u2019t save' })) {
        if (!(await saveDraft(true))) return false;
      }
    }
    S.composing = null;
    ws().classList.remove('composing');
    return true;
  }

  // ---------- options: extra addresses and signatures ----------

  // Show the Options page in the reading pane.
  async function openOptions() {
    if (S.composing && !(await leaveCompose())) return;
    S.openId = null; S.open = null;
    ws().classList.add('reading');
    try { await loadMe(); } catch (e) { return fail(e); }
    const me = S.me;
    const aliases = me.addresses.filter((a) => !a.main);
    // Run a change, then redraw the page and the folders.
    const change = async (json, okText) => {
      try {
        const r = await api('/api/aliases', { json });
        toast(r.warning ? okText + ' ' + r.warning : okText, { error: Boolean(r.warning) });
        await loadMailboxes(); await openOptions();
      } catch (e) { fail(e); }
    };
    // The "add an address" form.
    const local = h('input', { class: 'cl-input', placeholder: 'shop', 'aria-label': 'Part before the @', autocomplete: 'off' });
    const domain = h('select', { class: 'cl-input', 'aria-label': 'Domain' }, ...me.domains.map((d) => h('option', { value: d, text: d })));
    const own = h('input', { type: 'checkbox', checked: true });
    const addForm = h('form', { class: 'pm-alias-add', onsubmit: (e) => {
      e.preventDefault();
      change({ action: 'add', local: local.value.trim().toLowerCase(), domain: domain.value, inbox: own.checked }, `Added ${local.value.trim().toLowerCase()}@${domain.value}.`);
    } }, local, h('span', { text: '@' }), domain, h('label', { class: 'cl-small' }, own, ' Own inbox'),
    h('button', { class: 'cl-btn cl-btn-small', type: 'submit', text: 'Add address' }));
    // One row per extra address.
    const rows = aliases.map((a) => h('tr', {},
      h('td', {}, h('code', { text: a.address })),
      h('td', {}, h('label', { class: 'cl-small' }, h('input', { type: 'checkbox', checked: a.inbox, onchange: (e) => change({ action: 'inbox', address: a.address, inbox: e.target.checked },
        e.target.checked ? `Mail to ${a.address} now goes to its own inbox.` : `Mail to ${a.address} now goes to your Inbox.`) }), ' Own inbox')),
      h('td', { class: 'actions' }, h('button', { class: 'cl-btn cl-btn-small cl-btn-danger', type: 'button', text: 'Remove', onclick: async () => {
        if (await ask(`Remove ${a.address}? Mail sent to it will bounce. Mail you already have stays; its folder is removed only if it's empty.`, { ok: 'Remove', danger: true })) change({ action: 'remove', address: a.address }, `Removed ${a.address}.`);
      } }))));
    // One signature box per address.
    const sigs = me.addresses.map((a) => {
      const ta = h('textarea', { class: 'cl-input pm-sig', rows: 4, 'aria-label': 'Signature for ' + a.address, placeholder: `${ME.name}` });
      ta.value = a.signature || '';
      return h('div', { class: 'pm-sig-row' }, h('div', { class: 'cl-small' }, h('strong', { text: a.address }), a.main ? ' (your main address)' : ''), ta,
        h('div', {}, h('button', { class: 'cl-btn cl-btn-small', type: 'button', text: 'Save signature', onclick: async () => {
          try { await api('/api/signature', { json: { address: a.address, text: ta.value } }); a.signature = ta.value; toast('Signature saved.'); } catch (e) { fail(e); }
        } })));
    });
    $('#reader').replaceChildren(h('div', { class: 'pm-options' },
      h('div', { class: 'pm-compose-title', text: 'Options' }),
      h('div', { class: 'pm-opt-body' },
        h('a', { href: '#', class: 'pm-back', text: '‹ Back to messages', onclick: (e) => { e.preventDefault(); closeReader(); } }),
        h('h3', { text: 'Your addresses' }),
        h('p', { class: 'cl-small', text: `Your main address is ${ME.email}. Extra addresses deliver to this same account, either to your Inbox or to their own inbox folder, and you can send from them.` }),
        rows.length ? h('table', { class: 'cl-table' }, h('tbody', {}, ...rows)) : h('p', { class: 'cl-muted cl-small', text: 'No extra addresses yet.' }),
        aliases.length < (me.maxAliases || 20) ? addForm : h('p', { class: 'cl-small cl-muted', text: 'You have the most extra addresses allowed.' }),
        h('h3', { text: 'Signatures' }),
        h('p', { class: 'cl-small', text: 'Added at the bottom of new messages and above quoted text in replies. Each address can have its own.' }),
        ...sigs)));
    renderCommands();
  }

  // ---------- refresh ----------

  // Reload folders and the list (keeping ticks).
  async function refresh() {
    try { await loadMailboxes(); if (!S.composing) await loadList(true); } catch (e) { fail(e); }
  }

  // ---------- wiring ----------

  // Search: Enter searches, Escape clears.
  $('#search').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { S.search = e.target.value.trim(); S.view = null; openFolder(); }
    if (e.key === 'Escape') { e.target.value = ''; if (S.search) { S.search = ''; openFolder(); } }
  });
  // Quick views.
  for (const li of document.querySelectorAll('#quickViews li')) {
    li.addEventListener('click', () => { S.view = li.dataset.view; S.search = ''; $('#search').value = ''; openFolder(); });
  }
  // Keyboard shortcuts: Delete, N = new, J/K = next/previous message.
  document.addEventListener('keydown', (e) => {
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName);
    if (typing || S.composing) return;
    if (e.key === 'Delete' || (e.key === 'Backspace' && (e.metaKey || e.ctrlKey))) { const ids = targets(); if (ids.length) act('delete', ids, { label: 'Deleted' }); }
    if (e.key === 'n' && !e.metaKey && !e.ctrlKey) { e.preventDefault(); compose({}); }
    if ((e.key === 'j' || e.key === 'k') && S.emails.length) {
      const i = S.emails.findIndex((m) => m.id === S.openId);
      const next = S.emails[Math.max(0, Math.min(S.emails.length - 1, i + (e.key === 'j' ? 1 : -1)))];
      if (next) openMessage(next.id);
    }
  });
  // Warn before closing the tab with an unsaved message.
  window.addEventListener('beforeunload', (e) => { if (S.composing && S.composing.dirty) { e.preventDefault(); e.returnValue = ''; } });

  // Check for new mail every minute, and when the tab comes back into view.
  setInterval(() => { if (!document.hidden) refresh(); }, 60000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });

  // The Options link in the header.
  $('#optionsLink').addEventListener('click', (e) => { e.preventDefault(); openOptions(); });

  // Start: load addresses, then folders, then open the Inbox.
  loadMe().catch(() => {}).then(loadMailboxes).then(openFolder).catch(fail);
})();
