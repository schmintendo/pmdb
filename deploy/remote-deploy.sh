#!/usr/bin/env bash
# Deploy a release archive on the pmdb VPS.
#
# Usage:
#   remote-deploy.sh ARCHIVE COMMIT_SHA   deploy a new release
#   remote-deploy.sh --rollback SHA       repoint to an existing release
#
# The archive holds dist/, server/, scripts/, config/, src/ and the package files.
# Each release lives in $APP_DIR/releases/SHA and $APP_DIR/current points at
# the live one. Durable state stays outside releases: data/, .env and the
# plans file that PLANS_PATH names. A failed health check restores the
# previous release automatically.
set -euo pipefail

APP_DIR=${APP_DIR:-$HOME/pmdbfyi-node}
SESSION=${SESSION:-pmdb}
HEALTH_URL=${HEALTH_URL:-http://127.0.0.1:3000/api/health}
KEEP_RELEASES=${KEEP_RELEASES:-5}
KEEP_BACKUPS=${KEEP_BACKUPS:-10}

die() { echo "$*" >&2; exit 1; }

cd "$APP_DIR"
[[ -f .env ]] || die "missing $APP_DIR/.env"

# The shared paths must be absolute: a release directory cannot hold the
# database or the plans list without losing them on the next deploy.
db_path=$(sed -n 's/^DATABASE_PATH=//p' .env | tail -n 1)
plans_path=$(sed -n 's/^PLANS_PATH=//p' .env | tail -n 1)
[[ $db_path == /* && -s $db_path ]] || die ".env must set DATABASE_PATH to an existing absolute path"
[[ $plans_path == /* && -s $plans_path ]] || die ".env must set PLANS_PATH to an existing absolute path"

node_bin=$(ls -d "$HOME"/.nvm/versions/node/*/bin/node | sort -V | tail -n 1)
[[ -x $node_bin ]] || die "no Node.js found under $HOME/.nvm"

# Snapshot the live database before the release changes. The backup helper
# takes the catalog write lock, so a concurrent upload waits instead of
# producing a torn copy. Use the live release's copy when it exists.
backup_database() {
  local script dest
  for script in current/scripts/backup.mjs scripts/backup.mjs "$staging/scripts/backup.mjs"; do
    [[ -f $script ]] && break
    script=
  done
  [[ -n $script ]] || die "no backup script found under $APP_DIR"

  mkdir -p backups
  dest="backups/pre-deploy-$(date -u +%Y%m%dT%H%M%SZ)-$sha.sqlite"
  echo "backing up to $APP_DIR/$dest"
  "$node_bin" --env-file="$APP_DIR/.env" "$script" "$dest" || die "the database backup failed; nothing was changed"
  [[ -s $dest ]] || die "the backup is empty: $APP_DIR/$dest"
}

prune_backups() {
  local old
  while IFS= read -r old; do
    rm -rf "$old" "$old.nodes"
  done < <(ls -1t backups/pre-deploy-*.sqlite 2>/dev/null | tail -n +$((KEEP_BACKUPS + 1)))
}

stop_app() {
  local pid cwd
  tmux kill-session -t "$SESSION" 2>/dev/null || true
  # Kill leftovers whose working directory belongs to this app, so a second
  # checkout or a test instance on another port keeps running.
  for pid in $(pgrep -u "$(id -u)" -f 'server/index\.mjs' || true); do
    cwd=$(readlink "/proc/$pid/cwd" 2>/dev/null || true)
    case $cwd in
      "$APP_DIR" | "$APP_DIR"/*) kill "$pid" 2>/dev/null || true ;;
    esac
  done
  # The old process must release the port before the new one starts.
  for _ in $(seq 1 20); do
    curl -fsS -m 1 "$HEALTH_URL" >/dev/null 2>&1 || return 0
    sleep 0.5
  done
  echo "the old process still answers on $HEALTH_URL" >&2
  return 1
}

start_app() {
  tmux new-session -d -s "$SESSION" -c "$APP_DIR/current" \
    "exec $node_bin --env-file=$APP_DIR/.env server/index.mjs"
}

wait_healthy() {
  for _ in $(seq 1 30); do
    curl -fsS -m 2 "$HEALTH_URL" >/dev/null 2>&1 && return 0
    sleep 1
  done
  return 1
}

restart() {
  stop_app
  start_app
  if wait_healthy; then return 0; fi
  echo "health check failed on $HEALTH_URL" >&2
  tmux capture-pane -p -t "$SESSION" 2>/dev/null | tail -n 40 >&2 || true
  return 1
}

if [[ ${1:-} == --rollback ]]; then
  sha=${2:-}
  [[ $sha =~ ^[0-9a-f]{7,40}$ ]] || die "usage: remote-deploy.sh --rollback COMMIT_SHA"
  [[ -d releases/$sha ]] || die "no release $APP_DIR/releases/$sha"
  previous=$(readlink current 2>/dev/null || true)
  ln -sfn "releases/$sha" current
  if restart; then
    echo "now serving $sha"
    exit 0
  fi
  [[ -n $previous ]] && ln -sfn "$previous" current
  restart || true
  die "rollback to $sha failed; restored $previous"
fi

archive=${1:-}
sha=${2:-}
[[ -f $archive ]] || die "usage: remote-deploy.sh ARCHIVE COMMIT_SHA"
[[ $sha =~ ^[0-9a-f]{7,40}$ ]] || die "invalid commit sha: $sha"

staging=releases/.staging-$sha
release=releases/$sha
mkdir -p releases
rm -rf "$staging"
mkdir -p "$staging"
tar -xzf "$archive" -C "$staging"
if [[ ! -s $staging/dist/index.html || ! -s $staging/server/index.mjs ]]; then
  rm -rf "$staging"
  die "the archive is incomplete"
fi

backup_database

rm -rf "$release"
mv "$staging" "$release"
previous=$(readlink current 2>/dev/null || true)
ln -sfn "$release" current

if ! restart; then
  if [[ -n $previous ]]; then
    ln -sfn "$previous" current
    restart && echo "restored $previous" >&2
  fi
  exit 1
fi

echo "deployed $sha"
prune_backups

# Keep the newest releases plus the live one; enough to roll back a bad deploy.
live=$(readlink -f current)
while IFS= read -r dir; do
  [[ $(readlink -f "$dir") == "$live" ]] && continue
  rm -rf "$dir"
done < <(ls -1dt releases/*/ 2>/dev/null | tail -n +$((KEEP_RELEASES + 1)))
