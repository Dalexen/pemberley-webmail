'use strict';
// ============================================================================
// smtp.js — a tiny SMTP client. It hands a message that arrived through
// Cloudflare to the mail server's internal port, exactly like one mail server
// passing mail to another: EHLO, MAIL FROM, RCPT TO, DATA, the message, QUIT.
// ============================================================================
const net = require('net');           // plain TCP connections
const config = require('./config');   // MAIL_DOMAIN and the internal port

// Deliver `raw` (a Buffer holding the whole message) from `from` to `to`.
// Resolves to { ok, code, reply, permanent } and never throws.
function deliver({ host = 'stalwart', port = config.STALWART_INGEST_PORT, from, to, raw }) {
  return new Promise((resolve) => {
    // Open the connection to the mail server.
    const sock = net.connect(port, host);
    // Give up if the server goes silent for a minute.
    sock.setTimeout(60000);
    let buf = '';   // reply text received but not yet handled
    let step = 0;   // which step of the conversation we're on
    // The conversation: what reply code we expect, then what we send next.
    const steps = [
      { expect: 220, send: `EHLO pemberley.${config.MAIL_DOMAIN}\r\n` }, // greeting → introduce ourselves
      { expect: 250, send: `MAIL FROM:<${from || ''}>\r\n` },            // the envelope sender (may be empty)
      { expect: 250, send: `RCPT TO:<${to}>\r\n` },                      // the recipient
      { expect: 250, send: 'DATA\r\n' },                                 // "message follows"
      { expect: 354, data: true },                                       // server says "go ahead"
      { expect: 250, send: 'QUIT\r\n' },                                 // message accepted → say goodbye
      { expect: 221, done: true },                                       // goodbye acknowledged
    ];
    // Close the socket and report the result (only once).
    const finish = (result) => { sock.destroy(); resolve(result); };

    // Called whenever reply bytes arrive.
    sock.on('data', (chunk) => {
      // latin1 keeps every byte as one character, so nothing is lost.
      buf += chunk.toString('latin1');
      // Replies can span several lines; the last one has a space after the code ("250 OK").
      const lines = buf.split('\r\n');
      const complete = lines.slice(0, -1).find((l) => /^\d{3} /.test(l));
      if (!complete) return; // wait for the rest
      const code = Number(complete.slice(0, 3)); // the three-digit reply code
      const reply = lines.slice(0, -1).join(' '); // the full text, for error messages
      buf = '';
      const s = steps[step];
      // Unexpected code: 4xx means "try later", 5xx means "never".
      if (code !== s.expect) return finish({ ok: false, code, reply, permanent: code >= 500 });
      // Last step: success.
      if (s.done) return finish({ ok: true, code, reply });
      if (s.data) {
        // Send the message: normalise line endings to CRLF…
        let body = raw.toString('latin1').replace(/\r?\n/g, '\r\n');
        // …make sure it ends with a line break…
        if (!body.endsWith('\r\n')) body += '\r\n';
        // …and "dot-stuff" lines starting with "." so they aren't mistaken for the end marker.
        body = body.replace(/^\./gm, '..');
        sock.write(Buffer.from(body, 'latin1'));
        // A line with a single dot ends the message.
        sock.write('.\r\n');
      } else {
        // Send the next command.
        sock.write(s.send);
      }
      step++; // move on
    });
    // Silence for too long: treat as temporary.
    sock.on('timeout', () => finish({ ok: false, code: 0, reply: 'timeout', permanent: false }));
    // Connection problems: temporary too.
    sock.on('error', (e) => finish({ ok: false, code: 0, reply: String(e.message), permanent: false }));
  });
}

module.exports = { deliver };
