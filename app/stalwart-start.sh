#!/bin/sh
# =============================================================================
# stalwart-start.sh — starts the Stalwart mail server with an administrator
# password that is generated on the server the first time and shared with the
# Pemberley app through the /secrets folder. Nobody ever has to type it.
# =============================================================================
# Stop at the first error.
set -e
# Make sure the shared secrets folder exists.
mkdir -p /secrets
# First start only: create a random 32-character password.
if [ ! -s /secrets/stalwart-admin ]; then
  # New files readable by their owner only.
  umask 077
  # 48 random bytes → base64 → letters and digits only → first 32 characters.
  head -c 48 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c 32 > /secrets/stalwart-admin
fi
# First start only: tell Stalwart where to keep its data (an embedded RocksDB
# database in /var/lib/stalwart). Without this file Stalwart would wait in its
# interactive setup mode; with it, it starts straight away and Pemberley
# configures the rest (domain, ports, DKIM) through the admin API.
if [ ! -s /etc/stalwart/config.json ]; then
  mkdir -p /etc/stalwart
  echo '{"@type":"RocksDb","path":"/var/lib/stalwart/","blobSize":4096,"bufferSize":134217728,"poolWorkers":null,"cacheSize":null}' > /etc/stalwart/config.json
fi
# Stalwart reads its admin login ("admin:<password>") from this variable.
export STALWART_RECOVERY_ADMIN="admin:$(cat /secrets/stalwart-admin)"
# Replace this script with the mail server itself (so it gets signals directly).
exec /usr/local/bin/stalwart --config /etc/stalwart/config.json
