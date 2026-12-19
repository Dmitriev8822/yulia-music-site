#!/usr/bin/env bash
set -euo pipefail

# The subdomain must already exist in SprintHost and use Node.js 22.
domain="school.yulia-dmitrieva.ru"
ssh_cmd=(ssh -p "$SSH_PORT" -o StrictHostKeyChecking=yes -o BatchMode=yes)
rsync_ssh="ssh -p $SSH_PORT -o StrictHostKeyChecking=yes -o BatchMode=yes"
remote="$SSH_USER@$SSH_HOST"

# Fail safely instead of creating an unrelated directory if the host's layout differs.
"${ssh_cmd[@]}" "$remote" bash -s -- "$domain" <<'REMOTE'
set -euo pipefail
domain="$1"
base="$HOME/domains/$domain"
test -d "$base/public_html" || { echo "Missing subdomain document root: $base/public_html" >&2; exit 1; }
mkdir -p "$base/app/tmp"
chmod 700 "$base/app"
REMOTE

# Keep the database, credentials and backend code outside the public document root.
rsync -avz -e "$rsync_ssh" \
  --exclude='.env' --exclude='data/' --exclude='tmp/' --exclude='node_modules/' \
  ./school/ "$remote:domains/$domain/app/"

# Only these three client-side assets are served directly by the public web server.
rsync -avz -e "$rsync_ssh" \
  ./school/index.html ./school/app.js ./school/style.css \
  "$remote:domains/$domain/public_html/"

"${ssh_cmd[@]}" "$remote" bash -s -- "$domain" <<'REMOTE'
set -euo pipefail
domain="$1"
base="$HOME/domains/$domain"
app="$base/app"
docroot="$base/public_html"
test -f "$app/src/server.js"
test -f "$docroot/index.html"
cat > "$docroot/.htaccess" <<CONF
SetEnv GHOST_NODE_VERSION_CHECK false
PassengerStartupFile src/server.js
PassengerResolveSymlinksInDocumentRoot on
Require all granted
PassengerAppType node
PassengerAppRoot $app
Options -Indexes -MultiViews
CONF
chmod 644 "$docroot/.htaccess"
mkdir -p "$app/tmp"
touch "$app/tmp/restart.txt"
echo "Passenger configured for $domain, app root: $app"
if [ ! -f "$app/.env" ]; then
  echo "INITIAL SETUP REQUIRED: cd $app && npm22 run setup"
fi
REMOTE
