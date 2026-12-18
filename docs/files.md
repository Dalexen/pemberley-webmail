# A guide to every file

Every source file starts with a header explaining its job, and the code is
commented line by line. This page is the map.

| File | What it does |
| --- | --- |
| `compose.yaml` | Docker Compose: the mail server, Pemberley and cloudflared, with data in `./data`. |
| `zimaos/compose.yaml` | The same for ZimaOS/CasaOS import; downloads the app code from the GitHub release. |
| `Dockerfile` | Builds the Pemberley image from `node:22-alpine` and the `app/` folder. |
| `app/server.js` | The web server: sign-in, one-time-password flow, the webmail JSON API, admin pages, and starting the drop-off. |
| `app/stalwart-start.sh` | Starts the mail server; on first start creates its admin password and minimal config. |
| `app/lib/config.js` | Reads every setting from environment variables. |
| `app/lib/util.js` | HTML escaping, reading requests, cookies, responses, scrypt hashing, one-time passwords, rate limiting. |
| `app/lib/store.js` | Pemberley's settings file (`pemberley.json`) and secret files. |
| `app/lib/stalwart.js` | Administers the mail server: accounts, passwords, sending service, first-run setup, DKIM. |
| `app/lib/jmap.js` | Mail for a signed-in person over JMAP: folders, messages, drafts, sending, attachments. |
| `app/lib/smtp.js` | A tiny SMTP client that hands received mail to the mail server. |
| `app/lib/ingest.js` | The drop-off: checks the Worker's signature and delivers the message. |
| `app/lib/cloudflare.js` | "Connect Cloudflare": Email Routing, tunnel, Worker upload, DNS records, routing rules, with DNS safety checks. |
| `app/lib/views.js` | The HTML of every page. |
| `app/lib/icons.js` | The shared "Classic Live" icon set and app logos (also served to the browser). |
| `app/worker/inbound.js` | The Cloudflare Email Worker: signs each message and posts it to the drop-off. |
| `app/public/classic.css` | The shared "Classic Live" theme used by all four apps in this family. |
| `app/public/style.css` | Pemberley-only styles: message list, reading pane, compose form. |
| `app/public/icons.js` | Same as `app/lib/icons.js`, for the browser. |
| `app/public/app.js` | The webmail client in the browser. |
| `app/public/admin.js` | Admin page helpers: confirm prompts, password-box toggle, Copy buttons. |
| `app/public/auth.js` | Warns when "Retype password" doesn't match. |
| `app/public/icon.svg` | The app icon. |

## Sister projects

Pemberley shares its look with three other self-hosted apps:
**Netherfield NetBoot** (network-boot installer for ISO images),
**Rosings Arcade** (a web front-end for the Flashpoint game archive) and
**Longbourn Podcasts** (a podcast downloader).
