# Receiving mail through Cloudflare

## Use a subdomain if your domain already has mail

If `example.com` already receives mail somewhere else (iCloud, Google, Microsoft…),
use a subdomain such as `mail.example.com` for WebMail. Cloudflare Email
Routing can be turned on for just that subdomain, and WebMail only ever
touches DNS records for:

- `mail.example.com` (MX records added by Cloudflare, and the SPF TXT record)
- `pemberley._domainkey.mail.example.com` (DKIM)
- `_dmarc.mail.example.com` (DMARC)
- `mail-in.example.com` (the tunnel hostname for the drop-off)

**Don't** turn on Email Routing for `example.com` itself in that case: it
would replace the MX records your existing mail depends on.

## The API token

Cloudflare dashboard › My Profile › API Tokens › Create Token › **Custom token**:

| Scope | Permission | Access |
| --- | --- | --- |
| Account | Workers Scripts | Edit |
| Account | Cloudflare Tunnel | Edit |
| Zone | Email Routing Rules | Edit |
| Zone | DNS | Edit |
| Zone | Zone | Read |

Zone Resources: *Include › Specific zone › example.com*. If you add extra
domains on other zones (say `hl.example.org`), add each of those zones too
(another *Include › Specific zone* line), or choose *All zones*.

Paste it in admin › Receiving and press **Connect Cloudflare**. The token is
stored in `data/secrets/cloudflare-token` (owner-only) and is used only by the
server.

## What "Connect Cloudflare" does

1. Checks the token and finds the zone.
2. Turns on Email Routing for each mail domain (the main one and any extra
   ones). It refuses if another provider's MX records are on that name. For
   a subdomain it notes the parent domain's MX and SPF records first, then
   removes any record Cloudflare adds to the parent and checks the parent's
   MX records didn't change.
3. Creates a tunnel named `pemberley` whose only public route is
   `https://mail-in.example.com/ingest` → `http://pemberley:8081`, saves its run
   key for the `cloudflared` container, and points `mail-in.example.com` at it.
4. Generates a new ECDSA key pair, uploads the Worker with the private key as
   the secret `INGEST_KEY`, and keeps the public key to check signatures.
5. Adds or updates SPF, DKIM and DMARC for each mail domain.
6. Adds a routing rule for every address (each person's main address and
   their aliases), sending their mail to the Worker.

Pressing it again is safe: it updates what changed and rotates the signing key.

If turning on Email Routing fails (for example because the token lacks a
permission), turn it on in the dashboard instead: Email › Email Routing ›
Settings › **Subdomains**, add your subdomain, then press Connect again.
