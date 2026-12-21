# Pemberley WebMail

**WebMail** (codename Pemberley) is your own email server for a domain you
own, with a classic late-2000s webmail look: glossy sky-blue header, folder pane with little icons, and a toolbar of
**New · Reply · Delete · Junk · Move to**.

- **Webmail** with folders, search, flags, drafts, attachments, Junk and Deleted, drag-and-drop, keyboard shortcuts.
- **Admin pages** to add and remove people. A new person can get a **one-time password**; when they first sign in they choose their own.
- **More domains and aliases**: add extra domains (such as `hl.example.org`), and give each person extra addresses on any of them. Each alias can have **its own inbox** (a folder its mail goes to) or share the main one, and people can send from any of their addresses.
- **Signatures**, one per address, added to new messages and replies.
- **One sign-in for your home apps**: the sister apps ([NetBoot](https://github.com/Dalexen/netherfield-netboot), [Arcade](https://github.com/Dalexen/rosings-arcade), [Podcasts](https://github.com/Dalexen/longbourn-podcasts), [Wiki](https://github.com/Dalexen/lambton-wiki), [Network](https://github.com/Dalexen/meryton-network)) sign people in with their WebMail accounts, and `admin` with the WebMail admin password.
- **Receives mail through Cloudflare Email Routing**, so it works behind CGNAT or without open ports (T-Mobile, Starlink and similar).
- **Sends mail through any SMTP sending service** (Brevo, Mailgun, SMTP2GO, …), because many home internet providers block port 25.
- **Mail apps**: IMAP (993) and SMTP submission (465) for Apple Mail, Thunderbird, Outlook and others, on your own network or VPN.
- No frameworks and no npm packages: plain Node.js, and every line is commented.

WebMail is the web front-end and setup helper. The mail itself is stored and
filtered by the [Stalwart](https://stalw.art) mail server, which runs beside it.

> The look is inspired by webmail of around 2008–2011. WebMail isn't affiliated
> with Microsoft or any other mail provider, and it uses its own names and icons.


## What's new in 1.3.0

- **Updates itself**: an Updates page for administrators checks GitHub for new releases, installs one with a click, and can install them by itself at night (3–5 a.m.).
- **Remember this computer**: a box on the sign-in page keeps you signed in on that device for 30 days.
- Press Enter in the password box to sign in (mail and admin sign-in pages).
- Remembered sign-ins are kept encrypted (AES-256-GCM) on the server, so they survive restarts.

## How it works

```
                 internet                       │            your network
                                                │
 someone@gmail ─► Cloudflare Email Routing      │
                  └─► Worker "pemberley-inbound"│
                       signs the message        │
                       └─► Cloudflare Tunnel ───┼─► cloudflared ─► WebMail drop-off (8081) 
                                                │                   checks the signature
                                                │                   └─► Stalwart (stores, filters spam)
                                                │
 you, in a browser ─────────────────────────────┼─► WebMail webmail + admin (8085)
 your mail app ─────────────────────────────────┼─► Stalwart IMAP 993 / SMTP 465
                                                │
 outgoing mail ◄─ sending service (SMTP 587) ◄──┼── Stalwart
```

Only the drop-off is reachable from the internet, and only through the tunnel,
for the single path `/ingest`. Webmail and admin stay on your own network (use a
VPN such as Tailscale or WireGuard to reach them from elsewhere). See
[docs/how-it-works.md](docs/how-it-works.md) for the details.

## What you need

- A computer that's always on, with Docker (a home server, NAS, ZimaOS/CasaOS box, Raspberry Pi 4/5, VPS…).
- A domain on Cloudflare (the free plan is fine). You can use a **subdomain** such as
  `mail.example.com`, which leaves any existing mail on `example.com` untouched.
- An account with an SMTP sending service, for mail to outside addresses.

## Install with Docker Compose

```bash
git clone https://github.com/Dalexen/pemberley-webmail.git
cd pemberley-webmail
# edit compose.yaml: set MAIL_DOMAIN to your mail domain
docker compose up -d
```

Then open `http://<server>:8085/admin`, create the admin password, and follow
**Receiving** and **Sending** in the admin pages.

## Install on ZimaOS or CasaOS

In the dashboard, choose **App Store › Custom install › Import**, paste
[zimaos/compose.yaml](zimaos/compose.yaml), change `MAIL_DOMAIN`, and install.
The app downloads its code from this repository's release the first time it
starts.

## Setting up

1. **Admin password** — the first visit to `/admin` asks you to create it.
2. **Receiving** (admin › Receiving) — create a Cloudflare API token with the
   permissions listed on that page, paste it, press **Connect Cloudflare**.
   WebMail turns on Email Routing for your mail domain(s), creates the tunnel,
   uploads the Worker with a new signing key, adds SPF/DKIM/DMARC records, and
   a routing rule for each address. See [docs/cloudflare.md](docs/cloudflare.md).
3. **Sending** (admin › Sending) — enter your sending service's SMTP server,
   port, username and password. See [docs/sending.md](docs/sending.md).
4. **People** — add people. With a one-time password, the admin page shows it
   once; give it to them and they choose their own when they sign in.
5. **Domains and aliases** (optional) — add extra domains under admin ›
   Domains (or with `ALIAS_DOMAINS`), press **Connect Cloudflare** again so
   they receive mail, then give people aliases under People (or let them add
   their own under **Options** in the webmail). See
   [docs/how-it-works.md](docs/how-it-works.md#domains-and-aliases).
6. **Accounts** (optional) — to manage people for all the home apps in one
   place, install [Accounts](https://github.com/Dalexen/gracechurch-accounts),
   set `ACCOUNTS_URL` here and press **Allow** next to WebMail on Accounts'
   Apps page.

## Settings (environment variables)

| Variable | Default | What it does |
| --- | --- | --- |
| `MAIL_DOMAIN` | *(required)* | The domain of your addresses, e.g. `mail.example.com`. |
| `CLOUDFLARE_ZONE` | last two labels of `MAIL_DOMAIN` | Your Cloudflare zone, if that guess is wrong (e.g. `example.co.uk`). |
| `INGEST_HOSTNAME` | `mail-in.<zone>` | Public hostname of the drop-off (a tunnel CNAME is created for it). |
| `APP_NAME` | `WebMail` | Name in the header and page titles. |
| `ALIAS_DOMAINS` | *(none)* | Extra domains for aliases, comma-separated, e.g. `hl.example.org,hl.example.net`. More can be added on the Domains page. |
| `MAX_ALIASES` | `20` | How many aliases each person may have. |
| `APP_SIGNIN` | `true` | Let the sister apps on your network check sign-ins with WebMail (`false` turns it off). |
| `ACCOUNTS_URL` | (none) | The [Accounts](https://github.com/Dalexen/gracechurch-accounts) app's address: one list of people for all the home apps, which can also add and remove mailboxes here. See [docs/how-it-works.md](docs/how-it-works.md#the-accounts-app-libaccountsjs). |
| `OTP_DAYS` | `7` | How many days a one-time password stays valid. |
| `WORKER_NAME` | `pemberley-inbound` | Name of the Cloudflare Worker. |
| `STALWART_URL` | `http://stalwart:8080` | Where the mail server's API is. |
| `INGEST_PUBLIC_KEY` | *(set by Connect)* | Override the drop-off's public signing key (JWK). |
| `TZ` | `UTC` | Time zone for logs. |

## Security notes

- Keep port 8085 (webmail/admin) on your own network or VPN. Don't port-forward it.
- Passwords are checked by the mail server; WebMail keeps only a scrypt hash of the admin password.
- One-time passwords expire (7 days by default) and must be replaced at first sign-in.
- Every form and API call is protected against cross-site request forgery; sessions use `HttpOnly`, `SameSite=Strict` cookies.
- Messages are shown in a sandboxed frame with no scripts; pictures from the internet are blocked until you click **Show content**.
- The drop-off accepts only messages signed by your Worker (ECDSA P-256), less than 5 minutes old, never replayed, and only for your domain.
- WebMail refuses to change any DNS record outside your mail domains, their `_dmarc` / `_domainkey` names, and the drop-off hostname. For a subdomain such as `hl.example.org` it never changes the parent domain's mail records, and it refuses to turn on Email Routing for a name that already receives mail elsewhere.
- The sign-in check for the sister apps (`POST /api/auth/check`) only answers home-network and VPN addresses, is rate-limited, and refuses accounts that still have a one-time password.

## Files

See [docs/files.md](docs/files.md) for a guide to every file.

## The other home apps

WebMail shares the "Classic Live" look and the home accounts with [Gracechurch Accounts](https://github.com/Dalexen/gracechurch-accounts), [Netherfield NetBoot](https://github.com/Dalexen/netherfield-netboot), [Rosings Arcade](https://github.com/Dalexen/rosings-arcade), [Longbourn Podcasts](https://github.com/Dalexen/longbourn-podcasts), [Lambton Wiki](https://github.com/Dalexen/lambton-wiki), [Meryton Network](https://github.com/Dalexen/meryton-network), [Hunsford Backups](https://github.com/Dalexen/hunsford-backups) and [Kympton Virtual Machines](https://github.com/Dalexen/kympton-vms).
Your own apps can sign people in with the same accounts through the
[Accounts API](https://github.com/Dalexen/gracechurch-accounts-api).

## License

MIT — see [LICENSE](LICENSE). Stalwart and cloudflared are separate projects with their own licenses.
