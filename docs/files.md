# A guide to every file

Every source file starts with a header explaining its job, and the code is
commented line by line. This page is the map.

| File | What it does |
| --- | --- |
| `compose.yaml` | Docker Compose: the mail server, WebMail and cloudflared, with data in `./data`. |
| `zimaos/compose.yaml` | The same for ZimaOS/CasaOS import; downloads the app code from the GitHub release. |
| `Dockerfile` | Builds the WebMail image from `node:22-alpine` and the `app/` folder. |
| `app/server.js` | The web server: sign-in, one-time-password flow, the webmail JSON API (including aliases and signatures), admin pages, the sign-in check for the sister apps, and starting the drop-off. |
| `app/stalwart-start.sh` | Starts the mail server; on first start creates its admin password and minimal config. |
| `app/lib/config.js` | Reads every setting from environment variables. |
| `app/lib/util.js` | HTML escaping, reading requests, cookies, responses, scrypt hashing, one-time passwords, rate limiting. |
| `app/lib/store.js` | WebMail's settings file (`pemberley.json`) and secret files. |
| `app/lib/domains.js` | The list of mail domains (the main one plus extras) and checks on them. |
| `app/lib/stalwart.js` | Administers the mail server: accounts, aliases, domains, passwords, sending service, first-run setup, DKIM. |
| `app/lib/jmap.js` | Mail for a signed-in person over JMAP: folders, messages, drafts, sending, attachments, identities and signatures, the alias-inbox Sieve script. |
| `app/lib/smtp.js` | A tiny SMTP client that hands received mail to the mail server. |
| `app/lib/ingest.js` | The drop-off: checks the Worker's signature and delivers the message. |
| `app/lib/accounts.js` | The optional link to the Accounts app (`ACCOUNTS_URL`): joining, the provisioning key, who is turned off, and telling Accounts about new passwords. |
| `app/lib/cloudflare.js` | "Connect Cloudflare": Email Routing for each domain, tunnel, Worker upload, DNS records, routing rules, with DNS safety checks across zones. |
| `app/lib/views.js` | The HTML of every page. |
| `app/lib/icons.js` | The shared "Classic Live" icon set and app logos (also served to the browser). |
| `app/worker/inbound.js` | The Cloudflare Email Worker: signs each message and posts it to the drop-off. |
| `app/public/classic.css` | The shared "Classic Live" theme used by every app in this family. |
| `app/public/style.css` | WebMail-only styles: message list, reading pane, compose form, Options. |
| `app/public/icons.js` | Same as `app/lib/icons.js`, for the browser. |
| `app/public/dialog.js` | The shared "Are you sure?" and notice boxes, drawn inside the page in the classic look (the browser's own `confirm()` pop-ups don't show in some embedded browsers). Forms with `data-confirm` ask through it. |
| `app/public/app.js` | The webmail client in the browser, including Options (addresses and signatures). |
| `app/public/admin.js` | Admin page helpers: confirm prompts, password-box toggle, Copy buttons. |
| `app/public/auth.js` | Sign-in and password pages: hides the "@domain" hint once an @ is typed, and warns when "Retype password" doesn't match. |
| `app/public/icon.svg` | The app icon. |

## Sister projects

WebMail shares its look, and its sign-in, with five other self-hosted apps
(each with a codename for its repository):
**NetBoot** / Netherfield (network-boot installer for ISO images),
**Arcade** / Rosings (a web front-end for the Flashpoint game archive),
**Podcasts** / Longbourn (a podcast downloader),
**Wiki** / Lambton (offline Wikipedia) and
**Network** / Meryton (.local names for the apps).
