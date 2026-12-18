/* ===========================================================================
   dialog.js — "Are you sure?" questions and short notices, drawn as a box
   inside the page in the classic look. Shared by the home apps (WebMail,
   NetBoot, Arcade, Podcasts, Wiki, Network); each app keeps its own copy.

   Why not the browser's own confirm() and alert() pop-ups? Some browsers
   (embedded ones, such as the browser pane in the Claude app) don't show
   them at all and quietly answer "Cancel", so nothing could ever be removed
   there. A box in the page works in every browser.

   Use:
     ClassicDialog.confirm('Remove this game?', { ok: 'Remove', danger: true })
       .then(function (yes) { ... });
     ClassicDialog.alert('Please choose an .iso file.');
     <form data-confirm="Remove this game?"> ... </form>
       is asked automatically before it is sent (see the end of this file).

   Load it before the app's own script: <script src="/dialog.js"></script>
   =========================================================================== */
(function () {
  'use strict';

  // The app's name for the title bar, from the page title: "Pinball - Arcade" → "Arcade".
  function appName() {
    var parts = String(document.title || '').split(' - ');
    return parts[parts.length - 1].replace(/^\(\d+\)\s*/, '') || 'Question';
  }

  // Make an element with attributes and (optionally) text.
  function el(tag, attrs, text) {
    var e = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) { e.setAttribute(k, attrs[k]); });
    if (text != null) e.textContent = text;
    return e;
  }

  // <dialog> with showModal() is in every current browser; very old ones fall
  // back to the browser's own pop-ups.
  var supported = typeof window.HTMLDialogElement === 'function'
    && typeof document.createElement('dialog').showModal === 'function';

  // Show a box with `message` and `buttons` ([{ label, value, cls }]).
  // Resolves with the value of the button pressed; Escape gives `escValue`.
  // The text is set as plain text, so nothing in it is treated as HTML.
  function show(message, buttons, escValue, focusIndex) {
    return new Promise(function (resolve) {
      var d = el('dialog', { 'class': 'cl-dialog', 'aria-labelledby': 'cl-dialog-title', 'aria-describedby': 'cl-dialog-text' });
      d.appendChild(el('div', { 'class': 'cl-dialog-title', id: 'cl-dialog-title' }, appName()));
      d.appendChild(el('div', { 'class': 'cl-dialog-text', id: 'cl-dialog-text' }, message));
      var row = el('div', { 'class': 'cl-dialog-buttons' });
      var done = false;
      function finish(value) {
        if (done) return;
        done = true;
        try { d.close(); } catch (e) { /* already closed */ }
        d.remove();
        resolve(value);
      }
      var made = buttons.map(function (b) {
        var btn = el('button', { type: 'button', 'class': 'cl-btn ' + (b.cls || '') }, b.label);
        btn.addEventListener('click', function () { finish(b.value); });
        row.appendChild(btn);
        return btn;
      });
      d.appendChild(row);
      d.addEventListener('cancel', function (e) { e.preventDefault(); finish(escValue); }); // Escape
      document.body.appendChild(d);
      d.showModal();
      (made[focusIndex] || made[0]).focus();
    });
  }

  // Ask a yes/no question. options: ok (label of the yes button, default "OK"),
  // cancel (default "Cancel"), danger (true: the yes button is red and
  // "Cancel" has the focus, so pressing Enter doesn't remove anything).
  function confirm(message, options) {
    var o = options || {};
    if (!supported) return Promise.resolve(window.confirm(message));
    var ok = String(o.ok || 'OK');
    var cancel = String(o.cancel || 'Cancel');
    // A yes button that itself says "Cancel" (cancelling a download) would read
    // "Cancel / Cancel": make the pair "Yes" / "No".
    if (ok.toLowerCase() === cancel.toLowerCase()) { ok = 'Yes'; cancel = 'No'; }
    return show(message, [
      { label: ok, value: true, cls: o.danger ? 'cl-btn-danger' : 'cl-btn-primary' },
      { label: cancel, value: false },
    ], false, o.danger ? 1 : 0);
  }

  // Show a notice with an OK button.
  function alert(message) {
    if (!supported) { window.alert(message); return Promise.resolve(); }
    return show(message, [{ label: 'OK', value: undefined, cls: 'cl-btn-primary' }], undefined, 0);
  }

  window.ClassicDialog = { confirm: confirm, alert: alert };

  // ---- Forms with data-confirm="question" ----
  // Asked before the form is sent. "Yes" sends it again with the same button
  // (so the button's name and value go along) without asking twice. The yes
  // button is labelled like the form's button ("Remove", "Delete"...).
  var DANGER = /\b(delete|remove|cancel|unsubscribe|empty|erase|forget|reset|stop)\b/i;
  document.addEventListener('submit', function (e) {
    var form = e.target;
    var q = form && form.getAttribute && form.getAttribute('data-confirm');
    if (!q) return;
    if (form._clConfirmed) { form._clConfirmed = false; return; } // the "yes" re-send
    e.preventDefault();
    e.stopImmediatePropagation();
    var button = e.submitter && e.submitter.form === form ? e.submitter : form.querySelector('[type=submit]');
    var label = button ? (button.getAttribute('data-confirm-ok') || button.textContent).replace(/\s+/g, ' ').trim() : '';
    if (!label || label.length > 30) label = 'OK';
    var danger = Boolean(button && /danger/.test(button.className)) || DANGER.test(label) || DANGER.test(q.split(/[?.]/)[0]);
    confirm(q, { ok: label, danger: danger }).then(function (yes) {
      if (!yes) return;
      form._clConfirmed = true;
      if (typeof form.requestSubmit === 'function') form.requestSubmit(e.submitter && e.submitter.form === form ? e.submitter : undefined);
      else { form._clConfirmed = false; form.submit(); } // submit() doesn't fire the event again
    });
  }, true);
})();
