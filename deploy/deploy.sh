#!/usr/bin/env bash
# Deploys one commit on the EC2 host. Run as root (CI sends it through SSM Run Command):
#   deploy.sh <commit-sha>
# Each commit is built in its own release dir; /opt/upasona/current points at the live one.
# On a failed health check the previous release is restored and the script exits non-zero.
set -euo pipefail
SHA="${1:?usage: deploy.sh <commit-sha>}"
[[ "$SHA" =~ ^[0-9a-f]{40}$ ]] || { echo "invalid sha"; exit 2; }

BASE=/opt/upasona
REPO=$BASE/backend
RELEASES=$BASE/releases
CURRENT=$BASE/current
ENV_FILE=/etc/upasona/backend.env
SERVICE=upasona-backend
HEALTH=http://127.0.0.1:3000/health
KEEP=3

as_app() { runuser -u upasona -- "$@"; }
# Loads KEY=VALUE lines literally (no shell expansion) and runs a command as the app user.
with_env() {
  local -a vars=()
  while IFS= read -r line || [ -n "$line" ]; do
    [[ -z "$line" || "$line" == \#* ]] && continue
    vars+=("$line")
  done < "$ENV_FILE"
  runuser -u upasona -- env "${vars[@]}" "$@"
}
healthy() {
  for _ in $(seq 1 30); do
    curl -fs -o /dev/null --max-time 3 "$HEALTH" && return 0
    sleep 2
  done
  return 1
}

as_app git -C "$REPO" fetch -q origin main
as_app git -C "$REPO" cat-file -e "$SHA^{commit}"
REL=$RELEASES/$SHA
PREV=""
[ -L "$CURRENT" ] && PREV=$(readlink -f "$CURRENT")

if [ ! -f "$REL/dist/main.js" ]; then
  rm -rf "$REL"
  as_app mkdir -p "$REL"
  as_app bash -c "git -C '$REPO' archive '$SHA' | tar -x -C '$REL'"
  cd "$REL"
  as_app pnpm install --frozen-lockfile --ignore-scripts --reporter=silent
  as_app env NODE_OPTIONS=--max-old-space-size=1024 pnpm build
fi
cd "$REL"
with_env pnpm db:migrate

ln -sfn "$REL" "$CURRENT.tmp" && mv -T "$CURRENT.tmp" "$CURRENT"
systemctl restart "$SERVICE"
if healthy; then
  echo "deployed $SHA"
  ls -1dt "$RELEASES"/*/ | tail -n +$((KEEP + 1)) | grep -v -e "$REL" -e "${PREV:-none}" | xargs -r rm -rf || true
  exit 0
fi

echo "health check failed for $SHA"
journalctl -u "$SERVICE" -n 40 --no-pager || true
if [ -n "$PREV" ] && [ -d "$PREV" ] && [ "$PREV" != "$REL" ]; then
  ln -sfn "$PREV" "$CURRENT.tmp" && mv -T "$CURRENT.tmp" "$CURRENT"
  systemctl restart "$SERVICE"
  if healthy; then echo "rolled back to $(basename "$PREV")"; else echo "rollback also unhealthy"; fi
fi
exit 1
