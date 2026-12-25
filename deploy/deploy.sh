#!/bin/bash
# Copies DM Desk to another Mac and restarts com.dmdesk.server there. Nothing else on that Mac is touched.
# Where that Mac is comes from deploy/local.env. Start from deploy/local.env.example.
# The data folder (~/Library/Application Support/DMDesk) is never read, changed or deleted from here.
set -euo pipefail

HERE="$(cd "$(dirname "$0")/.." && pwd)"
[ -f "$HERE/deploy/local.env" ] || { echo 'Copy deploy/local.env.example to deploy/local.env and fill it in first.' >&2; exit 1; }
. "$HERE/deploy/local.env"
HOST="${DEPLOY_HOST:?is missing from deploy/local.env}"
KEY="${DEPLOY_KEY:?is missing from deploy/local.env}"
ORIGIN="${DMDESK_ORIGIN:?is missing from deploy/local.env}"
DEST="${DEPLOY_DEST:-Code/dm-desk}"          # inside the home folder on that Mac
NODE="${DEPLOY_NODE:-.local/opt/node/bin/node}" # the same
for v in "$DEST" "$NODE" "$ORIGIN"; do
  [[ "$v" =~ ^[A-Za-z0-9._:/-]+$ && "$v" != /* && "$v" != *..* ]] || { echo "This does not look right in deploy/local.env: $v" >&2; exit 1; }
done
SSH=(ssh -i "$KEY" -o BatchMode=yes -o ConnectTimeout=10)

grep -q '"name": "dm-desk"' "$HERE/package.json" || { echo "This is not the dm-desk folder: $HERE" >&2; exit 1; }

echo 'Running the tests'
(cd "$HERE" && npm test >/dev/null) || { echo 'The tests fail, so nothing was copied. Run: npm test' >&2; exit 1; }

echo 'Checking the other Mac'
"${SSH[@]}" "$HOST" /bin/bash -s -- "$DEST" "$NODE" <<'REMOTE'
set -euo pipefail
dest="$HOME/$1"
node="$HOME/$2"
"$node" -e 'if (Number(process.versions.node.split(".")[0]) < 24) { console.error("Node 24 is needed"); process.exit(1); }'
# The copy below removes files that no longer exist here, so the folder has to be ours or empty.
if [ -e "$dest" ] && [ -n "$(ls -A "$dest")" ] && ! grep -q '"name": "dm-desk"' "$dest/package.json" 2>/dev/null; then
  echo "$dest holds something other than DM Desk. Nothing was changed." >&2
  exit 1
fi
mkdir -p "$dest" "$HOME/Library/Logs/DMDesk" "$HOME/Library/LaunchAgents"
chmod 700 "$HOME/Library/Logs/DMDesk"
REMOTE

echo 'Copying'
# --delete works only inside $DEST. Anything excluded is neither copied nor deleted.
rsync -a --delete \
  --exclude '.git/' --exclude '.claude/' --exclude '.DS_Store' --exclude 'node_modules/' \
  --exclude 'secrets/' --exclude 'backups/' --exclude '*.sqlite' --exclude '*.sqlite-*' --exclude '*.log' --exclude '.env*' --exclude 'local.env' \
  -e "ssh -i '$KEY' -o BatchMode=yes" \
  "$HERE/" "$HOST:$DEST/"

echo 'Restarting com.dmdesk.server'
"${SSH[@]}" "$HOST" /bin/bash -s -- "$DEST" "$NODE" "$ORIGIN" <<'REMOTE'
set -euo pipefail
label='com.dmdesk.server'
domain="gui/$(id -u)"
plist="$HOME/Library/LaunchAgents/$label.plist"
new="$(mktemp)"
sed -e "s|__DEST__|$HOME/$1|g" -e "s|__NODE__|$HOME/$2|g" -e "s|__ORIGIN__|$3|g" -e "s|__HOME__|$HOME|g" "$HOME/$1/deploy/$label.plist" > "$new"
plutil -lint "$new" >/dev/null
mv "$new" "$plist"
chmod 644 "$plist"
# bootout lets it finish the message it is sending. Not running yet is fine.
launchctl bootout "$domain/$label" 2>/dev/null || true
for _ in $(seq 1 45); do launchctl print "$domain/$label" >/dev/null 2>&1 || break; sleep 1; done
launchctl bootstrap "$domain" "$plist"
for _ in $(seq 1 20); do
  if curl -fsS -o /dev/null http://127.0.0.1:8791/login.html 2>/dev/null; then echo 'DM Desk is running.'; exit 0; fi
  sleep 1
done
echo "It did not answer within 20 seconds. Look in $HOME/Library/Logs/DMDesk/server.log" >&2
exit 1
REMOTE
