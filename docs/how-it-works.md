# How WebMail works (codename Pemberley)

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
   setup, refuses old or replayed requests and addresses outside your domains,
   adds an `X-WebMail-Delivered-To` header naming the address it was sent to
   (removing any such header the sender added), then `app/lib/smtp.js` hands
   the message to Stalwart's internal port 2525.
6. Stalwart checks DKIM and DMARC, runs its spam filter, and files the message
   in Inbox or Junk.

If WebMail answers 550 (no such mailbox), the Worker rejects the message and
the sender gets a bounce. Any other failure makes Cloudflare try again later.

## Sending

Webmail creates the message in Drafts and submits it through JMAP. Stalwart
delivers local recipients directly; everything else goes to the sending
service you configured ("smarthost"), signed with your DKIM key.

The **From** menu offers every address a person has (their main address and
their aliases); the server only accepts addresses that are theirs.

## Signatures

Each address can have a signature (webmail › **Options**). It's stored as
the `textSignature` of that address's JMAP *Identity* in Stalwart, and added
below `-- ` to new messages, replies and forwards. Changing **From** swaps
in that address's signature.

## Domains and aliases

- **Domains.** `MAIL_DOMAIN` is the main domain. More can be added with
  `ALIAS_DOMAINS` or on admin › **Domains**. Each is created in Stalwart
  with its own DKIM key. Press **Connect Cloudflare** after adding one: it
  turns on Email Routing for it and adds its SPF, DKIM and DMARC records.
  For a subdomain such as `hl.example.org`, routing is turned on for that
  name only: WebMail checks the parent domain's mail records before and
  after, and removes anything Cloudflare adds there, so mail for
  `example.org` itself (say, at iCloud) is untouched. It refuses to turn on
  routing for a name that already has another provider's MX records.
  The Cloudflare token needs access to each domain's zone.
- **Aliases.** Extra addresses on any of the domains, stored in Stalwart as
  the account's aliases (so mail apps can send from them too), each with a
  Cloudflare routing rule. Admins manage them on the People page; people
  manage their own under **Options** (up to `MAX_ALIASES`).
- **Own inbox.** An alias marked "own inbox" gets a folder named after the
  address. WebMail installs a Sieve script for the person (named
  `webmail-aliases`, through JMAP) that files mail sent to that address
  into its folder, after sending spam to Junk:

  ```
  if anyof (envelope :is "to" "jane@hl.example.org",
            header :is "X-WebMail-Delivered-To" "jane@hl.example.org") {
    fileinto :create "jane@hl.example.org"; stop;
  }
  ```

  The script is brought up to date when the person signs in or opens
  their mail, and right away when an admin changes it.
- When an alias is removed, or its "own inbox" is switched off, its folder
  is removed too, but only if it's empty: a folder with mail in it stays,
  so nothing is lost. (The previous list of alias inboxes is remembered as
  `filterVersion`, so WebMail knows which folders were dropped.)

## Signing in and one-time passwords

- The sign-in page asks for a **user name** and shows the mail domain
  after the box (`@localmail.example.com`), so nobody has to type it. A full
  address, or an alias, works too (the domain hint hides once an `@` is typed).
- Sign-in is checked by Stalwart (WebMail asks it for a JMAP session).
- A one-time password is a normal Stalwart password with an expiry date.
  WebMail marks the person as "must change"; after signing in they can't
  reach their mail until they choose a password. Choosing one removes the
  expiry date.
- The admin password is separate: WebMail stores an scrypt hash of it.

## One sign-in for the home apps

The sister apps (NetBoot, Arcade, Podcasts, Wiki, Network) don't keep their
own accounts. Their sign-in page posts the user name and password to
WebMail's `POST /api/auth/check`, which:

- only answers home-network and VPN addresses, and only if `APP_SIGNIN`
  is on;
- is rate-limited per app, address and user name;
- for `admin` / `administrator`, checks the WebMail admin password and
  answers `{ ok: true, admin: true }`;
- for anyone else, checks the password with Stalwart, refuses accounts that
  still have a one-time password, and answers with their name and address.

People can type their user name (`jane`), their own address or one of their
aliases; an alias signs in to the account it belongs to. An address on a
domain WebMail doesn't handle (usually a typo) gets a message saying so,
rather than "wrong password". WebMail's own sign-in page works the same way.

Each app remembers a scrypt hash of a successful sign-in for 30 days, so it
keeps working on its own when WebMail is down (see each app's
`lib/signin.js`).

## The Accounts app (lib/accounts.js)

With `ACCOUNTS_URL` set, WebMail works together with the Accounts app (one
list of people for all the home apps). WebMail stays where mailboxes and
their passwords live; Accounts asks WebMail to check passwords
(`/api/auth/check`, above) and manages mailboxes through WebMail.

- **Joining.** WebMail makes an id, a random key and a second random key,
  the *provisioning key*, keeps them in `accounts-link.json` (readable by
  WebMail only), and asks to join Accounts, sending a SHA-256 of its key and
  the provisioning key. The administrator presses **Allow** on Accounts' Apps
  page. WebMail keeps only a SHA-256 of the provisioning key for checking.
- **Mailbox management for Accounts** (`/api/provision/...`, home network
  only, and only with the provisioning key once WebMail is allowed):
  `GET users` lists mailboxes; `POST create`, `password`, `name` and `remove`
  add a mailbox (with a one-time or a chosen password), change a password,
  rename, or delete a mailbox with its mail. Changes made this way appear on
  the People page and in the activity list ("from Accounts").
- **New passwords.** When someone chooses a new password in WebMail, or the
  administrator sets one on the People page, WebMail tells Accounts
  (`POST /api/apps/password`), so every app takes it at once.
- **Turned off in Accounts.** Every five minutes WebMail copies who Accounts
  has turned off. People without WebMail access can't open WebMail's pages;
  people turned off entirely aren't vouched for to other apps either. Their
  mail keeps arriving, and mail apps keep working (they sign in to the mail
  server itself).

Without `ACCOUNTS_URL`, none of this runs and WebMail manages its people on
its own.

## Where things are kept

| Folder | Contents |
| --- | --- |
| `data/stalwart/etc` | Stalwart's `config.json` (where its database is). |
| `data/stalwart/data` | Stalwart's database: mailboxes, settings, DKIM key. |
| `data/pemberley` | `pemberley.json`: admin password hash, people and their aliases, extra domains, settings, activity log. |
| `data/secrets` | `stalwart-admin` (generated), `relay-password`, `cloudflare-token`. Owner-only files. |
| `data/tunnel` | `token`: the tunnel's run key, written during Connect. |
