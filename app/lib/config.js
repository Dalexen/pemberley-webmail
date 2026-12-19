'use strict';
// ============================================================================
// config.js — every setting WebMail (codename Pemberley) reads from its
// environment, in one place.
// Set these in compose.yaml (or your container manager). Only MAIL_DOMAIN is
// required; everything else has a sensible default.
// ============================================================================

// Read an environment variable, trimmed, or fall back to a default.
function env(name, fallback = '') {
  // process.env holds the container's environment variables as strings.
  const v = process.env[name];
  // Use the default when the variable is missing or blank.
  return v === undefined || v.trim() === '' ? fallback : v.trim();
}

// The mail domain this server handles, e.g. "mail.example.com" (lower-cased).
const MAIL_DOMAIN = env('MAIL_DOMAIN').toLowerCase();
// Stop right away with a clear message if it is missing: nothing works without it.
if (!MAIL_DOMAIN) {
  // Print why we are stopping…
  console.error('MAIL_DOMAIN is not set. Set it to the domain your addresses use, e.g. mail.example.com');
  // …and exit with an error code so the container manager shows the app as failed.
  process.exit(1);
}

// The Cloudflare zone (the domain you added to Cloudflare). For "mail.example.com"
// this defaults to the last two labels, "example.com". Set it for domains such as
// "example.co.uk" where that guess is wrong.
const ZONE = env('CLOUDFLARE_ZONE', MAIL_DOMAIN.split('.').slice(-2).join('.')).toLowerCase();

module.exports = {
  // Name shown in the header, page titles and sign-in page.
  APP_NAME: env('APP_NAME', 'WebMail'),
  // The mail domain (see above).
  MAIL_DOMAIN,
  // The Cloudflare zone (see above).
  ZONE,
  // Where the Stalwart mail server's web/JMAP port is, inside the container network.
  STALWART_URL: env('STALWART_URL', 'http://stalwart:8080'),
  // Stalwart's internal SMTP port that accepts mail handed over by Cloudflare.
  STALWART_INGEST_PORT: Number(env('STALWART_INGEST_PORT', '2525')),
  // Folder for Pemberley's own small settings file.
  DATA_DIR: env('DATA_DIR', '/data'),
  // Folder for secret files (mail server admin password, relay password, tokens).
  SECRETS_DIR: env('SECRETS_DIR', '/secrets'),
  // Folder shared with the optional bundled cloudflared container.
  TUNNEL_DIR: env('TUNNEL_DIR', '/tunnel'),
  // Public hostname of the mail drop-off, reached through a Cloudflare Tunnel.
  INGEST_HOSTNAME: env('INGEST_HOSTNAME', `mail-in.${ZONE}`).toLowerCase(),
  // The drop-off's PUBLIC signature key (JSON Web Key). Can also be set in the admin page.
  INGEST_PUBLIC_KEY: env('INGEST_PUBLIC_KEY'),
  // Port for webmail + admin inside the container.
  WEB_PORT: Number(env('WEB_PORT', '8080')),
  // Port for the mail drop-off inside the container.
  INGEST_PORT: Number(env('INGEST_PORT', '8081')),
  // How many days a one-time password stays valid.
  OTP_DAYS: Number(env('OTP_DAYS', '7')),
  // Name of the Cloudflare Worker that receives mail.
  WORKER_NAME: env('WORKER_NAME', 'pemberley-inbound'),
  // Extra domains people can have alias addresses on, comma-separated, e.g.
  // "hl.example.com,hl.example.org". More can be added in admin › Domains.
  ALIAS_DOMAINS: env('ALIAS_DOMAINS').toLowerCase().split(',').map((d) => d.trim()).filter(Boolean),
  // The most alias addresses one person may have.
  MAX_ALIASES: Number(env('MAX_ALIASES', '20')),
  // Let other apps on your network (NetBoot, Arcade, Podcasts, Wiki...) check
  // WebMail sign-ins through /api/auth/check. "false" turns that off.
  APP_SIGNIN: env('APP_SIGNIN', 'true') !== 'false',
  // The Accounts app's address (e.g. http://192.168.12.220:8094). Empty = no
  // Accounts: WebMail manages its people on its own, as before. See lib/accounts.js.
  ACCOUNTS_URL: env('ACCOUNTS_URL', ''),
};
