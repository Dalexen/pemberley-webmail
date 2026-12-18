# Sending mail to outside addresses

Most home internet connections block outgoing port 25, and mail sent directly
from a home IP address is usually treated as spam. Pemberley therefore sends
mail for outside addresses through a sending service ("smarthost") over port
587 or 465. Mail between people on your own domain never leaves the server.

## Choosing a service

Any service that offers SMTP with a username and password works. Some with free
tiers (check their current terms): Brevo, SMTP2GO, Mailgun, Mailjet, Amazon SES.

1. Create an account and add your **mail domain** (e.g. `mail.example.com`) as a
   sending domain. The service will ask you to add DNS records (usually its own
   DKIM key and an SPF include); add those in Cloudflare.
2. Create SMTP credentials (often called an "SMTP key").
3. In Pemberley admin › Sending, enter the SMTP server, port (587), username and
   password, then **Save and apply**.

For Brevo, Mailgun, SendGrid and SMTP2GO Pemberley also adds the service's SPF
include to the SPF record it manages. For other services, add their include to
the SPF record for your mail domain yourself.

## DMARC

Pemberley publishes `v=DMARC1; p=none` for your mail domain, which asks
receivers only to report. When you've checked that mail you send arrives with
DKIM passing, change it to `p=quarantine` to tell receivers to treat fakes as
spam.
