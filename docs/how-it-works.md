# How Pemberley works

## The three containers

| Container | Image | Job |
| --- | --- | --- |
| `pemberley-stalwart` | `stalwartlabs/stalwart:v1-alpine` | The mail server. Stores mailboxes, filters spam, signs outgoing mail with DKIM, sends through your sending service, and offers IMAP/SMTP to mail apps. |
| `pemberley` | built from this repo (Node.js 22) | Webmail, admin pages, Cloudflare setup, and the mail drop-off. |
| `pemberley-tunnel` | `cloudflare/cloudflared` | Keeps an outgoing connection to Cloudflare so the Worker can reach the drop-off. |

## Receiving

1. A message for `jane@mail.example.com` reaches Cloudflare, because Email
   Routing put Cloudflare's MX records on `mail.example.com`.
2. A routing rule for `jane@mail.example.com` hands it to the Worker
   (`app/worker/inbound.js`).
3. The Worker reads the raw message, signs
   `pemberley-ingest-v1 \n timestamp \n from \n to \n sha256(message)` with its
   private key (ECDSA P-256), and POSTs it to
   `https://mail-in.example.com/ingest` with the signature in headers.
4. Cloudflare sends that request down the tunnel to `cloudflared`, which passes
   it to the `pemberley` container on port 8081. The tunnel only routes the
   path `/ingest`; anything else gets a 404 at Cloudflare.
5. `app/lib/ingest.js` checks the signature against the public key saved during
   setup, refuses old or replayed requests and addresses outside your domain,
   then `app/lib/smtp.js` hands the message to Stalwart's internal port 2525.
6. Stalwart checks DKIM and DMARC, runs its spam filter, and files the message
   in Inbox or Junk.

If Pemberley answers 550 (no such mailbox), the Worker rejects the message and
the sender gets a bounce. Any other failure makes Cloudflare try again later.

## Sending

Webmail creates the message in Drafts and submits it through JMAP. Stalwart
delivers local recipients directly; everything else goes to the sending
service you configured ("smarthost"), signed with your DKIM key.

## Signing in and one-time passwords

- Sign-in is checked by Stalwart (Pemberley asks it for a JMAP session).
- A one-time password is a normal Stalwart password with an expiry date.
  Pemberley marks the person as "must change"; after signing in they can't
  reach their mail until they choose a password. Choosing one removes the
  expiry date.
- The admin password is separate: Pemberley stores an scrypt hash of it.

## Where things are kept

| Folder | Contents |
| --- | --- |
| `data/stalwart/etc` | Stalwart's `config.json` (where its database is). |
| `data/stalwart/data` | Stalwart's database: mailboxes, settings, DKIM key. |
| `data/pemberley` | `pemberley.json`: admin password hash, people, settings, activity log. |
| `data/secrets` | `stalwart-admin` (generated), `relay-password`, `cloudflare-token`. Owner-only files. |
| `data/tunnel` | `token`: the tunnel's run key, written during Connect. |
