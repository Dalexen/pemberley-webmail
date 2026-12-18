// ============================================================================
// Pemberley WebMail — inbound mail Worker for Cloudflare Email Routing
// ----------------------------------------------------------------------------
// Cloudflare Email Routing receives mail for your domain and runs this Worker
// for every message. The Worker passes the raw message to your Pemberley server
// through a Cloudflare Tunnel, and signs it so Pemberley knows it really came
// from this Worker.
//
// Settings the Worker needs (Workers & Pages > this Worker > Settings > Variables):
//   INGEST_URL  (text)    e.g. https://mail-in.example.com/ingest
//   INGEST_KEY  (secret)  the PRIVATE signing key, a JSON Web Key (ECDSA P-256).
//                         Pemberley's matching PUBLIC key checks the signature.
// ============================================================================

// Turn bytes into base64url text (the URL-safe form of base64, without "=" padding).
function base64url(bytes) {
  // Build a binary string one byte at a time, because btoa() works on strings.
  let s = '';
  // Walk every byte of the input.
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  // Encode, then swap the two characters that are not URL-safe and drop padding.
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

// Turn bytes into lowercase hexadecimal text (used for the message fingerprint).
function hex(bytes) {
  // Each byte becomes two hex digits; join them all together.
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// The Worker module: Cloudflare calls email() once per incoming message.
export default {
  async email(message, env) {
    // Refuse anything over 25 MiB (Cloudflare's own limit for Email Routing).
    if (message.rawSize > 25 * 1024 * 1024) {
      // setReject() sends a permanent "rejected" answer back to the sender.
      message.setReject('Message too large');
      // Nothing more to do for this message.
      return;
    }

    // Read the whole raw message (headers + body) into memory as bytes.
    const body = await new Response(message.raw).arrayBuffer();
    // Note when we signed it; Pemberley refuses signatures older than 5 minutes.
    const timestamp = String(Date.now());
    // The envelope sender (may be empty for bounce messages).
    const from = message.from || '';
    // The envelope recipient: the address on your domain this copy is for.
    const to = message.to;
    // A SHA-256 fingerprint of the message, so the signature covers the content.
    const digest = hex(await crypto.subtle.digest('SHA-256', body));
    // The exact text that gets signed; Pemberley rebuilds it the same way.
    const signed = `pemberley-ingest-v1\n${timestamp}\n${from}\n${to}\n${digest}`;

    // Load the private signing key from the INGEST_KEY secret (a JSON Web Key).
    const key = await crypto.subtle.importKey(
      'jwk', JSON.parse(env.INGEST_KEY), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign'],
    );
    // Sign the text with ECDSA over SHA-256.
    const signature = await crypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' }, key, new TextEncoder().encode(signed),
    );

    // Will hold Pemberley's answer.
    let res;
    try {
      // Hand the message to Pemberley's drop-off through the tunnel.
      res = await fetch(env.INGEST_URL, {
        // POST = "here is something for you".
        method: 'POST',
        headers: {
          // The body is a raw email message.
          'Content-Type': 'message/rfc822',
          // Signature details Pemberley checks before accepting anything.
          'X-Pemberley-Timestamp': timestamp,
          'X-Pemberley-Signature': base64url(signature),
          // The envelope addresses (they are part of what was signed).
          'X-Envelope-From': from,
          'X-Envelope-To': to,
        },
        // The raw message bytes.
        body,
      });
    } catch (err) {
      // Network trouble: throwing makes Cloudflare tell the sender "try again later".
      throw new Error('The mail server is unreachable right now: ' + err);
    }

    // 200 means delivered into the mailbox: done.
    if (res.ok) return;
    // Read Pemberley's explanation (shortened) for the bounce or the log.
    const detail = (await res.text()).slice(0, 300);
    // 550 means "this will never work" (e.g. no such mailbox): reject permanently.
    if (res.status === 550) {
      message.setReject(detail || 'Mailbox unavailable');
      return;
    }
    // Anything else is temporary: throw so the sender retries later.
    throw new Error(`The mail server deferred the message (${res.status}): ${detail}`);
  },
};
