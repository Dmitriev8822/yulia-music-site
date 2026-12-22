#!/usr/bin/env bash
set -euo pipefail

domain="school.yulia-dmitrieva.ru"
remote="$SSH_USER@$SSH_HOST"
ssh_cmd=(ssh -p "$SSH_PORT" -o StrictHostKeyChecking=yes -o BatchMode=yes)
rsync_ssh="ssh -p $SSH_PORT -o StrictHostKeyChecking=yes -o BatchMode=yes"

# SprintHost can place a subdomain inside its parent domain.
# Identify the actual document root by testing a temporary HTTP probe, not by guessing a path.
mapfile -t candidates < <("${ssh_cmd[@]}" "$remote" bash -s <<'REMOTE'
set -euo pipefail
test -d "$HOME/domains" || exit 0
find "$HOME/domains" -maxdepth 8 -type f -name index.html -print0 |
while IFS= read -r -d '' index; do
  if grep -Fq 'ДШИ · Нагрузка и табель' "$index"; then
    dirname "$index"
  fi
done
REMOTE
)
if (("${#candidates[@]}"==0)); then
  echo "School index.html not found in ~/domains. Check the subdomain folder in SprintHost." >&2
  exit 1
fi

probe="__school_deploy_probe_${GITHUB_RUN_ID:-manual}_${GITHUB_RUN_ATTEMPT:-0}.txt"
token="school-deploy-${GITHUB_RUN_ID:-manual}-${GITHUB_RUN_ATTEMPT:-0}"
matches=()
for candidate in "${candidates[@]}"; do
  "${ssh_cmd[@]}" "$remote" bash -s -- "$candidate" "$probe" "$token" <<'REMOTE'
set -euo pipefail
printf '%s' "$3" > "$1/$2"
REMOTE
  body="$(curl -fsS --max-time 12 "https://$domain/$probe" || true)"
  "${ssh_cmd[@]}" "$remote" bash -s -- "$candidate" "$probe" <<'REMOTE'
rm -f -- "$1/$2"
REMOTE
  if [[ "$body" == "$token" ]]; then matches+=("$candidate"); fi
done

if (("${#matches[@]}"!=1)); then
  printf 'Unable to uniquely identify school subdomain root. Matches: %s\n' "${#matches[@]}" >&2
  printf 'Candidate: %s\n' "${candidates[@]}" >&2
  exit 1
fi
docroot="${matches[0]}"
echo "Verified school document root: $docroot"

# Store backend and private data OUTSIDE the HTTP document root.
app_root="${SCHOOL_APP_ROOT:-}"
if [[ -z "$app_root" ]]; then
  app_root="$("${ssh_cmd[@]}" "$remote" 'printf "%s" "$HOME/school-dshi-app"')"
fi
if [[ "$app_root" == "$docroot" || "$app_root" == "$docroot/"* ]]; then
  echo "Unsafe app root inside the public document root" >&2
  exit 1
fi
"${ssh_cmd[@]}" "$remote" bash -s -- "$app_root" <<'REMOTE'
set -euo pipefail
mkdir -p "$1/tmp"
chmod 700 "$1"
REMOTE

rsync -avz -e "$rsync_ssh" \
  --exclude='.env' --exclude='data/' --exclude='backups/' --exclude='tmp/' --exclude='node_modules/' \
  ./school/ "$remote:$app_root/"

rsync -avz -e "$rsync_ssh" \
  ./school/index.html ./school/app.js ./school/style.css \
  "$remote:$docroot/"

"${ssh_cmd[@]}" "$remote" bash -s -- "$docroot" "$app_root" <<'REMOTE'
set -euo pipefail
docroot="$1"
app="$2"
test -f "$app/passenger.cjs"
cat > "$docroot/.htaccess" <<CONF
SetEnv GHOST_NODE_VERSION_CHECK false
PassengerStartupFile passenger.cjs
PassengerResolveSymlinksInDocumentRoot on
Require all granted
PassengerAppType node
PassengerAppRoot $app
Options -Indexes -MultiViews
CONF
chmod 644 "$docroot/.htaccess"
mkdir -p "$app/tmp"
touch "$app/tmp/restart.txt"
echo "Passenger configured: app root $app"
if [ ! -f "$app/.env" ]; then
  # Never print initial credentials in public CI logs.
  (cd "$app" && umask 077 && npm22 run setup > .initial-admin-credentials.txt)
  chmod 600 "$app/.initial-admin-credentials.txt" "$app/.env"
  echo "Initial credentials saved securely: $app/.initial-admin-credentials.txt"
else
  echo "Existing .env preserved; no password reset"
fi
node22 --check "$app/passenger.cjs"
node22 --check "$app/src/server.js"
touch "$app/tmp/restart.txt"

REMOTE
