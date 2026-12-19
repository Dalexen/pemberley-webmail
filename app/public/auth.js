/* ===========================================================================
   auth.js — small helpers for the sign-in and password pages:
     • the "@domain" after the user name box hides once an @ is typed
       (a full address works too);
     • "Retype password" warns right away when it doesn't match.
   =========================================================================== */
(function () {
  'use strict';
  const at = document.querySelector('[data-domain]');
  const nameBox = at && at.parentNode.querySelector('input');
  if (nameBox) {
    const show = () => { at.hidden = nameBox.value.includes('@'); };
    nameBox.addEventListener('input', show);
    show();
  }
  for (const form of document.querySelectorAll('form')) {
    // The new-password box and the retype box in this form (if both exist).
    const pw = form.querySelector('input[name=password][autocomplete=new-password]');
    const confirm = form.querySelector('input[name=confirm]');
    if (!pw || !confirm) continue;
    // Mark the retype box invalid (the browser shows the message) while they differ.
    const check = () => confirm.setCustomValidity(confirm.value && confirm.value !== pw.value ? "Those passwords don't match." : '');
    pw.addEventListener('input', check);
    confirm.addEventListener('input', check);
  }
})();
