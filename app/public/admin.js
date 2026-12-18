/* ===========================================================================
   admin.js — small helpers for the admin pages: "are you sure?" prompts,
   showing the password box only when "I'll set their password" is chosen,
   and Copy buttons.
   =========================================================================== */
(function () {
  'use strict';
  // Forms with data-confirm ask first (e.g. "Remove jane@...?").
  for (const f of document.querySelectorAll('form[data-confirm]')) {
    f.addEventListener('submit', (e) => { if (!confirm(f.dataset.confirm)) e.preventDefault(); });
  }

  // The "Add a person" form: show the password box only for "I'll set their password now".
  const setPw = document.querySelector('.pm-set-pw');
  if (setPw) {
    const input = setPw.querySelector('input');
    const sync = () => {
      const mode = document.querySelector('input[name=mode]:checked'); // the chosen radio button
      const show = mode && mode.value === 'set';
      setPw.hidden = !show;          // show or hide the box
      input.required = show;         // only required when shown
      if (!show) input.value = '';   // don't send a hidden password
    };
    for (const r of document.querySelectorAll('input[name=mode]')) r.addEventListener('change', sync);
    sync(); // set the right state on page load
  }

  // Copy text to the clipboard. The modern API needs HTTPS; on a plain-HTTP home
  // network we fall back to the older "select and copy" method.
  function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text);
    const ta = document.createElement('textarea'); // an off-screen text box…
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
    document.body.append(ta);
    ta.select();                                   // …selected…
    const ok = document.execCommand('copy');       // …and copied
    ta.remove();
    return ok ? Promise.resolve() : Promise.reject(new Error('Copy failed'));
  }
  // Briefly change the button's label to show it worked.
  function done(btn, ok) {
    const label = btn.dataset.label || btn.textContent;
    btn.dataset.label = label;
    btn.textContent = ok ? 'Copied' : 'Copy failed';
    setTimeout(() => { btn.textContent = label; }, 1800);
  }
  // Buttons with data-copy="#id" copy that element's text.
  for (const b of document.querySelectorAll('[data-copy]')) {
    b.addEventListener('click', () => {
      const el = document.querySelector(b.dataset.copy);
      copyText(el ? el.textContent : '').then(() => done(b, true), () => done(b, false));
    });
  }
})();
