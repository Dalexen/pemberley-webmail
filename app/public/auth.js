/* ===========================================================================
   auth.js — on the password pages, warn right away when "Retype password"
   doesn't match, before the form is sent.
   =========================================================================== */
(function () {
  'use strict';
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
