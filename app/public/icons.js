/* ===========================================================================
   "Classic Live" icon set — small, colourful 16×16 SVG icons drawn for this
   theme, plus a glossy "orb" badge used as each app's logo.
   Works in two places:
     • in Node:    const icons = require('./icons');  icons.svg('inbox')
     • in browser: <script src="/icons.js"></script>  ClassicIcons.svg('inbox')
   =========================================================================== */
(function (root) {
  'use strict';

  // Each entry is the inside of a 16×16 SVG. Colours are baked in so the icons
  // look like the cheerful toolbar icons of the late 2000s.
  const PATHS = {
    // A blue in-tray with a white arrow dropping into it.
    inbox: '<path d="M1.5 9.5 3.5 3h9l2 6.5v4a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1z" fill="#3a86d6" stroke="#1c5aa6"/><path d="M1.5 9.5h4l1 2h3l1-2h4" fill="#cfe4fb" stroke="#1c5aa6"/><path d="M8 4v4.5M6 6.5 8 8.5l2-2" stroke="#fff" stroke-width="1.6" fill="none" stroke-linecap="round"/>',
    // An orange warning shield for junk mail.
    junk: '<path d="M8 1.2 14 3.5v4c0 3.5-2.6 6.2-6 7.3C4.6 13.7 2 11 2 7.5v-4z" fill="#f39a1e" stroke="#b45f00"/><path d="M8 4.5v4.5" stroke="#fff" stroke-width="1.8" stroke-linecap="round"/><circle cx="8" cy="11.3" r="1" fill="#fff"/>',
    // A sheet of paper with a yellow pencil.
    drafts: '<path d="M3 1.5h6.5L12 4v10.5H3z" fill="#fff" stroke="#6f86a3"/><path d="M5 6h5M5 8h5M5 10h3" stroke="#9fb3cb"/><path d="m9.5 13.8 5-5 1.2 1.2-5 5-1.8.6z" fill="#f6c343" stroke="#9a6d00"/>',
    // An envelope with a green "going out" arrow.
    sent: '<rect x="1" y="4" width="11" height="8" rx="1" fill="#fff" stroke="#6f86a3"/><path d="m1.5 4.5 5 4 5-4" fill="none" stroke="#6f86a3"/><path d="M10 10.5h4.5M12.8 8.5l2 2-2 2" stroke="#2f8a2f" stroke-width="1.8" fill="none" stroke-linecap="round" stroke-linejoin="round"/>',
    // A grey waste bin.
    trash: '<path d="M3 4h10l-1 10.5H4z" fill="#c8d2de" stroke="#5f7189"/><path d="M2 4h12M6 2.5h4" stroke="#5f7189" stroke-width="1.3" stroke-linecap="round"/><path d="M6 6.5v6M8 6.5v6M10 6.5v6" stroke="#8495ab"/>',
    // A yellow folder.
    folder: '<path d="M1 3.5h5l1.5 1.5H15v8.5H1z" fill="#f7cf5c" stroke="#b58a12"/><path d="M1 6.5h14" stroke="#e5b52e"/>',
    // A brown archive box.
    archive: '<rect x="1.5" y="2.5" width="13" height="3" fill="#d9a35b" stroke="#8a5a1c"/><path d="M2.5 5.5h11v8h-11z" fill="#f0c27e" stroke="#8a5a1c"/><path d="M6 8h4" stroke="#8a5a1c" stroke-width="1.4" stroke-linecap="round"/>',
    // An envelope with a little gold star: "new message".
    new: '<rect x="1" y="4" width="12" height="9" rx="1" fill="#fff" stroke="#3a6ea8"/><path d="m1.5 4.5 5.5 4.5 5.5-4.5" fill="none" stroke="#3a6ea8"/><path d="m12.5 .8.9 1.9 2 .3-1.5 1.4.4 2-1.8-1-1.8 1 .4-2-1.5-1.4 2-.3z" fill="#f6c343" stroke="#b08000" stroke-width=".6"/>',
    // Blue curved arrows for reply, reply-all and forward.
    reply: '<path d="M6 3.5 1.8 7.5 6 11.5V9c4 0 6.5 1 8 4-.5-4.5-3-7.5-8-8z" fill="#3a86d6" stroke="#1c5aa6" stroke-linejoin="round"/>',
    replyall: '<path d="M8 3.5 3.8 7.5 8 11.5V9c3.5 0 5.5 1 6.8 4-.5-4.5-2.5-7.5-6.8-8z" fill="#3a86d6" stroke="#1c5aa6" stroke-linejoin="round"/><path d="M5 3.5 1 7.5l4 4" fill="none" stroke="#1c5aa6" stroke-width="1.3" stroke-linejoin="round"/>',
    forward: '<path d="M10 3.5l4.2 4-4.2 4V9c-4 0-6.5 1-8 4 .5-4.5 3-7.5 8-8z" fill="#3a86d6" stroke="#1c5aa6" stroke-linejoin="round"/>',
    // A red "X" for delete.
    delete: '<path d="m3.5 3.5 9 9m0-9-9 9" stroke="#c42b1c" stroke-width="2.6" stroke-linecap="round"/><path d="m3.5 3.5 9 9m0-9-9 9" stroke="#f08a7e" stroke-width=".8" stroke-linecap="round"/>',
    // A red flag on a pole.
    flag: '<path d="M3.5 15V1.5" stroke="#5f7189" stroke-width="1.4"/><path d="M4 2h9l-2 3 2 3H4z" fill="#e2473a" stroke="#a52a1e"/>',
    flagOff: '<path d="M3.5 15V1.5" stroke="#b7c3d1" stroke-width="1.4"/><path d="M4 2h9l-2 3 2 3H4z" fill="none" stroke="#b7c3d1"/>',
    // A paperclip.
    attach: '<path d="M11 4.5 5.5 10a1.6 1.6 0 0 0 2.3 2.3l6-6a3 3 0 0 0-4.3-4.3l-6.2 6.2a4.4 4.4 0 0 0 6.2 6.2l4-4" fill="none" stroke="#5f7189" stroke-width="1.3" stroke-linecap="round"/>',
    // A magnifying glass.
    search: '<circle cx="6.5" cy="6.5" r="4.3" fill="#e6f1fc" stroke="#3a6ea8" stroke-width="1.5"/><path d="m9.8 9.8 4.5 4.5" stroke="#3a6ea8" stroke-width="2.2" stroke-linecap="round"/>',
    // Two green circling arrows.
    refresh: '<path d="M13 7a5 5 0 1 0-1.4 4" fill="none" stroke="#2f8a2f" stroke-width="1.8" stroke-linecap="round"/><path d="M13.8 2.8 13.4 7.4 9 6.3z" fill="#2f8a2f"/>',
    // A closed envelope (generic mail).
    mail: '<rect x="1" y="3" width="14" height="10" rx="1" fill="#fff" stroke="#3a6ea8"/><path d="m1.5 3.5 6.5 5 6.5-5" fill="none" stroke="#3a6ea8"/>',
    // An opened envelope (mark as read).
    mailOpen: '<path d="M1 7 8 2l7 5v7H1z" fill="#fff" stroke="#3a6ea8"/><path d="m1.5 7.2 6.5 4.3 6.5-4.3" fill="none" stroke="#3a6ea8"/>',
    // A person (people/users).
    user: '<circle cx="8" cy="5" r="3" fill="#f2c9a0" stroke="#9a6a3c"/><path d="M2 15c.5-3.5 3-5 6-5s5.5 1.5 6 5z" fill="#3a86d6" stroke="#1c5aa6"/>',
    // A gear (settings).
    settings: '<path d="M8 1.5 9.2 3l1.9-.4.5 1.9 1.9.6-.4 1.9L14.5 8 13.1 9.1l.4 1.9-1.9.5-.6 1.9-1.9-.4L8 14.5 6.9 13l-1.9.4-.5-1.9-1.9-.6.4-1.9L1.5 8 2.9 6.9 2.5 5l1.9-.5.6-1.9 1.9.4z" fill="#9fb0c4" stroke="#5f7189" stroke-linejoin="round"/><circle cx="8" cy="8" r="2.2" fill="#fff" stroke="#5f7189"/>',
    // A blue up-arrow over a tray (upload).
    upload: '<path d="M2 11v3h12v-3" fill="none" stroke="#5f7189" stroke-width="1.4"/><path d="M8 11V2.5M4.8 5.5 8 2.3l3.2 3.2" fill="none" stroke="#2f7fd0" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
    // A green down-arrow over a tray (download).
    download: '<path d="M2 11v3h12v-3" fill="none" stroke="#5f7189" stroke-width="1.4"/><path d="M8 2v8.5M4.8 7.5 8 10.7l3.2-3.2" fill="none" stroke="#2f8a2f" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
    // A shiny disc (ISO image).
    disc: '<circle cx="8" cy="8" r="6.6" fill="#dfe8f3" stroke="#6f86a3"/><path d="M8 1.4a6.6 6.6 0 0 1 6.6 6.6" stroke="#9fd3f7" stroke-width="2.2" fill="none"/><path d="M1.4 8A6.6 6.6 0 0 0 8 14.6" stroke="#f7c6e8" stroke-width="2.2" fill="none"/><circle cx="8" cy="8" r="1.8" fill="#fff" stroke="#6f86a3"/>',
    // A computer monitor (a client machine).
    computer: '<rect x="1.5" y="2" width="13" height="9" rx="1" fill="#3a86d6" stroke="#1c5aa6"/><rect x="2.8" y="3.3" width="10.4" height="6.4" fill="#bfe0fb"/><path d="M6 14h4M8 11v3" stroke="#5f7189" stroke-width="1.4"/>',
    // A green "play" triangle.
    play: '<circle cx="8" cy="8" r="6.8" fill="#43a843" stroke="#2a7a2a"/><path d="M6.3 4.8v6.4L11.5 8z" fill="#fff"/>',
    // An orange RSS feed badge.
    rss: '<rect x="1" y="1" width="14" height="14" rx="3" fill="#f2891f" stroke="#c0640a"/><circle cx="4.6" cy="11.4" r="1.4" fill="#fff"/><path d="M3.5 7.3a5.2 5.2 0 0 1 5.2 5.2M3.5 3.8a8.7 8.7 0 0 1 8.7 8.7" fill="none" stroke="#fff" stroke-width="1.7" stroke-linecap="round"/>',
    // A game controller.
    game: '<path d="M4 4.5h8a3.5 3.5 0 0 1 3.3 4.5l-.8 3a1.8 1.8 0 0 1-3.2.5L10 11H6l-1.3 1.5a1.8 1.8 0 0 1-3.2-.5l-.8-3A3.5 3.5 0 0 1 4 4.5z" fill="#6c7a8c" stroke="#3b4757"/><path d="M4.3 6.5v3M2.8 8h3" stroke="#fff" stroke-width="1.2"/><circle cx="11" cy="7" r=".9" fill="#f05a4a"/><circle cx="12.6" cy="8.6" r=".9" fill="#43a843"/>',
    // A microphone (podcasts).
    mic: '<rect x="5.5" y="1.5" width="5" height="8" rx="2.5" fill="#8a6fd1" stroke="#5a43a3"/><path d="M3.5 7.5a4.5 4.5 0 0 0 9 0M8 12v2.5M5.5 14.5h5" fill="none" stroke="#5f7189" stroke-width="1.3" stroke-linecap="round"/>',
    // A star (favourites).
    star: '<path d="m8 1.3 2 4.1 4.5.6-3.3 3.1.8 4.5L8 11.5l-4 2.1.8-4.5L1.5 6l4.5-.6z" fill="#f6c343" stroke="#b08000" stroke-linejoin="round"/>',
    // A green tick and a red cross for status lists.
    ok: '<circle cx="8" cy="8" r="6.8" fill="#43a843" stroke="#2a7a2a"/><path d="m4.8 8.2 2.2 2.2 4.2-4.6" fill="none" stroke="#fff" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>',
    bad: '<circle cx="8" cy="8" r="6.8" fill="#e2473a" stroke="#a52a1e"/><path d="m5.5 5.5 5 5m0-5-5 5" stroke="#fff" stroke-width="1.8" stroke-linecap="round"/>',
    // A server tower.
    server: '<rect x="3.5" y="1" width="9" height="14" rx="1" fill="#8e9db0" stroke="#4d5b6d"/><path d="M5 4h6M5 6h6" stroke="#cfd8e3"/><circle cx="6" cy="11.5" r=".9" fill="#5fe05a"/>',
    // A house (the home page).
    home: '<path d="M8 1.6 1.2 7.6h2v6.8h3.8V10h2v4.4h3.8V7.6h2z" fill="#f2f6fb" stroke="#3a6ea8" stroke-linejoin="round"/><path d="M7 10h2v4.4H7z" fill="#e8a33d"/>',
    // An open book (articles, the Wiki).
    book: '<path d="M1.5 3.5c2.4-.9 4.6-.6 6.5.8v10c-1.9-1.4-4.1-1.7-6.5-.8z" fill="#fff" stroke="#3a6ea8"/><path d="M14.5 3.5c-2.4-.9-4.6-.6-6.5.8v10c1.9-1.4 4.1-1.7 6.5-.8z" fill="#e4f0fc" stroke="#3a6ea8"/><path d="M3.3 6.2c1.2-.3 2.4-.1 3.3.4M3.3 8.4c1.2-.3 2.4-.1 3.3.4M9.4 6.6c.9-.5 2.1-.7 3.3-.4" stroke="#9fb3cb"/>',
    // A blue globe (the internet, languages).
    globe: '<circle cx="8" cy="8" r="6.8" fill="#4aa3e8" stroke="#1c5aa6"/><path d="M1.5 8h13M8 1.2c-2.4 2-2.4 11.6 0 13.6M8 1.2c2.4 2 2.4 11.6 0 13.6M2.6 4.6h10.8M2.6 11.4h10.8" fill="none" stroke="#d8ecfb" stroke-width=".9"/>',
    // Three linked boxes (a network).
    network: '<rect x="5.5" y="1" width="5" height="4" rx=".6" fill="#8e9db0" stroke="#4d5b6d"/><rect x="1" y="11" width="5" height="4" rx=".6" fill="#3a86d6" stroke="#1c5aa6"/><rect x="10" y="11" width="5" height="4" rx=".6" fill="#43a843" stroke="#2a7a2a"/><path d="M8 5v3M3.5 11V8h9v3" fill="none" stroke="#4d5b6d" stroke-width="1.2"/>',
    // A shield (blocking ads and trackers).
    shield: '<path d="M8 1.2 14 3.5v4c0 3.5-2.6 6.2-6 7.3C4.6 13.7 2 11 2 7.5v-4z" fill="#43a843" stroke="#2a7a2a"/><path d="m5.2 8 2 2 3.8-4" fill="none" stroke="#fff" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>',
    // A key (passwords).
    key: '<circle cx="5" cy="8" r="3.3" fill="#f6c343" stroke="#9a6d00"/><circle cx="4.3" cy="8" r="1" fill="#fff"/><path d="M8.2 8H15v2.2M12.5 8v1.6" fill="none" stroke="#9a6d00" stroke-width="1.6"/>',
    // A clock face with a green "going back" arrow: a backup.
    clock: '<circle cx="8.5" cy="8.5" r="6" fill="#fff" stroke="#3a6ea8"/><path d="M8.5 5v3.7l2.4 1.4" stroke="#1c5aa6" stroke-width="1.4" fill="none" stroke-linecap="round"/><path d="M1.2 6.8a7.4 7.4 0 0 1 2-3.6M1 3.2v3.5h3.4" stroke="#2f8a2f" stroke-width="1.4" fill="none" stroke-linecap="round" stroke-linejoin="round"/>',
    // A silver laptop: a computer (a Mac).
    laptop: '<rect x="3" y="3" width="10" height="7.5" rx="1" fill="#d9e6f5" stroke="#5f7189"/><rect x="4.3" y="4.2" width="7.4" height="5.1" fill="#6fb3ee"/><path d="M1 11.5h14l-1 2H2z" fill="#c8d2de" stroke="#5f7189" stroke-linejoin="round"/>',
    // A monitor showing a smaller window: a virtual machine.
    vm: '<rect x="1.5" y="2" width="13" height="9.5" rx="1" fill="#2f4e73" stroke="#1d3553"/><rect x="3" y="3.4" width="10" height="6.7" fill="#4fa3e0"/><rect x="5" y="4.8" width="6" height="4" fill="#e8f3fd" stroke="#1d5f9c" stroke-width=".7"/><path d="M5 4.8h6v1H5z" fill="#1d5f9c"/><path d="M6 11.5h4l.6 2H5.4z" fill="#8a9bb0"/><path d="M4 14h8" stroke="#5f7189" stroke-linecap="round"/>',
    // A power symbol, green: start.
    power: '<circle cx="8" cy="8.6" r="5.4" fill="none" stroke="#2c9a3c" stroke-width="2.2" stroke-dasharray="26 8" stroke-dashoffset="-4" stroke-linecap="round"/><path d="M8 2v6" stroke="#2c9a3c" stroke-width="2.2" stroke-linecap="round"/>',
    // A red square: stop.
    stop: '<rect x="3" y="3" width="10" height="10" rx="2" fill="#e0453c" stroke="#a3222d"/>',
    // Two people: everyone's accounts.
    people: '<circle cx="5.5" cy="5" r="2.4" fill="#f6c343" stroke="#9a6d00"/><path d="M1 13.5c0-2.8 2-4.5 4.5-4.5S10 10.7 10 13.5z" fill="#3a86d6" stroke="#1c5aa6"/><circle cx="11" cy="5.6" r="2" fill="#f8d77e" stroke="#9a6d00"/><path d="M9.2 9.4c.6-.3 1.2-.4 1.8-.4 2.2 0 4 1.5 4 4.5h-4" fill="#7cb6ec" stroke="#1c5aa6"/>',
  };

  // Wrap one icon's inside in a full <svg> element.
  function svg(name, extraClass) {
    // Fall back to the folder icon if a name is unknown.
    const body = PATHS[name] || PATHS.folder;
    // aria-hidden: icons are decoration; buttons carry their own text labels.
    return `<svg class="cl-icon${extraClass ? ' ' + extraClass : ''}" viewBox="0 0 16 16" aria-hidden="true">${body}</svg>`;
  }

  // The glossy rounded "orb" used as an app's logo. colour = base colour,
  // glyph = the inside of a 64×64 drawing (white shapes) for this app.
  function orb(id, top, bottom, glyph) {
    return `<svg viewBox="0 0 64 64" aria-hidden="true"><defs>`
      // The body gradient (light at the top, deep at the bottom).
      + `<linearGradient id="${id}b" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${top}"/><stop offset="1" stop-color="${bottom}"/></linearGradient>`
      // The glassy shine across the upper half.
      + `<linearGradient id="${id}s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".75"/><stop offset="1" stop-color="#fff" stop-opacity=".05"/></linearGradient>`
      + `</defs><rect x="2" y="2" width="60" height="60" rx="14" fill="url(#${id}b)" stroke="rgba(0,0,0,.25)"/>`
      + glyph
      + `<path d="M6 16a10 10 0 0 1 10-10h32a10 10 0 0 1 10 10v8c-9 5-21 7-26 7S15 29 6 24z" fill="url(#${id}s)"/></svg>`;
  }

  // One logo per app, each with its own colour and picture.
  const LOGOS = {
    // WebMail (codename Pemberley): a white envelope on blue.
    pemberley: () => orb('pm', '#5fb0f2', '#1c5aa6',
      '<rect x="13" y="19" width="38" height="27" rx="3" fill="#fff"/><path d="m14 21 18 14 18-14" fill="none" stroke="#2f7fd0" stroke-width="3.2" stroke-linejoin="round"/>'),
    // NetBoot (codename Netherfield): a disc with a network arrow, on green.
    netboot: () => orb('nb', '#72d06a', '#1f7a2a',
      '<circle cx="30" cy="34" r="15" fill="#fff"/><circle cx="30" cy="34" r="4.5" fill="#2f8a2f"/><path d="M44 14v14M38 22l6 6 6-6" fill="none" stroke="#fff" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>'),
    // Arcade (codename Rosings): a joystick, on orange.
    arcade: () => orb('ra', '#ffb347', '#c45a00',
      '<rect x="14" y="38" width="36" height="11" rx="4" fill="#fff"/><path d="M32 38V25" stroke="#fff" stroke-width="4" stroke-linecap="round"/><circle cx="32" cy="21" r="7" fill="#e2473a" stroke="#fff" stroke-width="2.5"/><circle cx="43" cy="43.5" r="2.6" fill="#2f7fd0"/>'),
    // Wiki (codename Lambton): an open book, on teal.
    wiki: () => orb('lw', '#6fd6e0', '#137483',
      '<path d="M10 20c7-3 14-2 21 3v24c-7-5-14-6-21-3z" fill="#fff"/><path d="M54 20c-7-3-14-2-21 3v24c7-5 14-6 21-3z" fill="#e3f7f9"/><path d="M15 27c4-1 8-.5 11 1.5M15 32c4-1 8-.5 11 1.5M38 28.5c3-2 7-2.5 11-1.5M38 33.5c3-2 7-2.5 11-1.5" stroke="#5fb8c2" stroke-width="1.6" stroke-linecap="round"/>'),
    // Network (codename Meryton): three linked computers, on slate blue.
    network: () => orb('mn', '#9db4d6', '#33507a',
      '<rect x="24" y="13" width="16" height="11" rx="2" fill="#fff"/><rect x="10" y="40" width="16" height="11" rx="2" fill="#fff"/><rect x="38" y="40" width="16" height="11" rx="2" fill="#fff"/><path d="M32 24v8M18 40v-8h28v8" fill="none" stroke="#fff" stroke-width="3.2" stroke-linejoin="round"/>'),
    // Backups (codename Hunsford): a clock with a circling arrow, on crimson.
    backups: () => orb('hb', '#f48a8a', '#a3222d',
      '<circle cx="33" cy="34" r="15" fill="#fff"/><path d="M33 25v10l7 4" fill="none" stroke="#a3222d" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round"/><path d="M12 31a21 21 0 0 1 6-12M11 17v10h10" fill="none" stroke="#fff" stroke-width="3.6" stroke-linecap="round" stroke-linejoin="round"/>'),
    // Accounts (codename Gracechurch): two people and a key, on gold.
    accounts: () => orb('ga', '#ffd86b', '#b07a00',
      '<circle cx="25" cy="24" r="7" fill="#fff"/><path d="M12 48c0-8 6-13 13-13s13 5 13 13z" fill="#fff"/><circle cx="42" cy="27" r="5.5" fill="#fff3c9"/><path d="M36 37c2-1.2 4-1.8 6-1.8 6 0 10 4.6 10 12.8H40" fill="#fff3c9"/>'),
    // Virtual Machines (codename Kympton): a monitor with a window, on teal.
    vms: () => orb('km', '#6fd6c8', '#11746a',
      '<rect x="13" y="15" width="38" height="27" rx="3" fill="#fff"/><rect x="17" y="19" width="30" height="19" fill="#11746a"/><rect x="22" y="23" width="20" height="12" fill="#e9fbf8"/><path d="M22 23h20v3H22z" fill="#6fd6c8"/><path d="M27 42h10l2 6H25z" fill="#fff"/>'),
    // Podcasts (codename Longbourn): a microphone, on purple.
    podcasts: () => orb('lp', '#b493f2', '#4d2f9e',
      '<rect x="25" y="14" width="14" height="23" rx="7" fill="#fff"/><path d="M19 30a13 13 0 0 0 26 0M32 43v7M25 50h14" fill="none" stroke="#fff" stroke-width="3.5" stroke-linecap="round"/>'),
    // Torrents: a download arrow into a tray, on green.
    torrents: () => orb('tr', '#7fd99a', '#1e7a45',
      '<path d="M32 12v24M22 27l10 10 10-10" fill="none" stroke="#fff" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/><path d="M14 40v8h36v-8" fill="none" stroke="#fff" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>'),
    // Speed Test: a speedometer, on cyan.
    speedtest: () => orb('st', '#6fd0f5', '#0f6c99',
      '<path d="M13 43a19 19 0 1 1 38 0" fill="none" stroke="#fff" stroke-width="5" stroke-linecap="round"/><path d="M32 43 42 27" stroke="#fff" stroke-width="4.5" stroke-linecap="round"/><circle cx="32" cy="43" r="4.5" fill="#fff"/>'),
    // Assistant: a speech bubble with a spark, on indigo.
    assistant: () => orb('as', '#9aa8ff', '#3340a8',
      '<path d="M12 18h40v24H30l-9 8v-8h-9z" fill="#fff" stroke-linejoin="round"/><path d="M32 22l2.6 6.4L41 31l-6.4 2.6L32 40l-2.6-6.4L23 31l6.4-2.6z" fill="#3340a8"/>'),
    // Game servers: a server box with a joystick button, on red-orange.
    gameservers: () => orb('gs', '#ff9b7a', '#b33a12',
      '<rect x="14" y="14" width="36" height="14" rx="3" fill="#fff"/><rect x="14" y="34" width="36" height="14" rx="3" fill="#fff"/><circle cx="42" cy="21" r="3" fill="#b33a12"/><circle cx="42" cy="41" r="3" fill="#b33a12"/><path d="M19 21h12M19 41h12" stroke="#b33a12" stroke-width="3" stroke-linecap="round"/>'),
    // Any other link: a globe, on grey-blue.
    link: () => orb('ln', '#b9c7d9', '#4b5e78',
      '<circle cx="32" cy="32" r="17" fill="none" stroke="#fff" stroke-width="4"/><path d="M15 32h34M32 15c-9 9-9 25 0 34M32 15c9 9 9 25 0 34" fill="none" stroke="#fff" stroke-width="3.5"/>'),
    // Media server (e.g. Jellyfin): a play button on a screen, on violet.
    media: () => orb('md', '#d08bf0', '#6a1f8f',
      '<rect x="12" y="16" width="40" height="28" rx="4" fill="#fff"/><path d="M28 23v14l12-7z" fill="#6a1f8f"/><path d="M24 50h16" stroke="#fff" stroke-width="4" stroke-linecap="round"/>'),
  };

  // Everything this file offers.
  const api = { svg, PATHS, logo: (app) => (LOGOS[app] || LOGOS.pemberley)() };
  // Node: export it. Browser: put it on window.ClassicIcons.
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.ClassicIcons = api;
})(typeof window !== 'undefined' ? window : globalThis);
