#!/usr/bin/env bash
# `npm run deploy`: build and publish what is on origin/main, from a tree of its own.
#
# learn and news call this from their postdeploy (`cd ../txt.txid.uk && npm run deploy`). It used to build the working
# checkout, so an uncommitted edit here went live with the next learn or news deploy, and two of them at once wrote the
# same dist/ while the other was uploading it. news moved to the same pattern on 2026-12-03 (ops-scripts deploy-news.sh).
set -euo pipefail

REPO=$(cd "$(dirname "$0")/.." && pwd)
TREE="${TXT_DEPLOY_TREE:-$HOME/projects/txt.txid.uk-deploy}"
LOCK="${TMPDIR:-/tmp}/txt-deploy.lock"

# One deploy at a time. A learn and a news deploy can end together, so the second waits instead of failing.
GOT=0
for _ in $(seq 1 120); do
  if mkdir "$LOCK" 2>/dev/null; then GOT=1; break; fi
  OWNER=$(cat "$LOCK/pid" 2>/dev/null || true)
  if [ -n "$OWNER" ] && ! kill -0 "$OWNER" 2>/dev/null; then rm -rf "$LOCK"; continue; fi
  sleep 10
done
[ "$GOT" = 1 ] || { echo "[txt-deploy] another deploy held the lock for 20 minutes" >&2; exit 1; }
echo $$ > "$LOCK/pid"
trap '[ "$(cat "$LOCK/pid" 2>/dev/null)" = "$$" ] && rm -rf "$LOCK"' EXIT

git -C "$REPO" fetch --quiet origin main
if [ -e "$TREE/.git" ]; then
  git -C "$TREE" checkout --quiet --force --detach origin/main
  git -C "$TREE" clean -fdq -e dist -e dist-gemini -e dist-gopher -e .wrangler
else
  git -C "$REPO" worktree prune
  git -C "$REPO" worktree add --quiet --detach "$TREE" origin/main
fi
AHEAD=$(git -C "$REPO" rev-list --count origin/main..HEAD 2>/dev/null || echo 0)
DIRTY=$(git -C "$REPO" status --porcelain 2>/dev/null | wc -l | tr -d ' ')
if [ "$AHEAD" != 0 ] || [ "$DIRTY" != 0 ]; then echo "[txt-deploy] note: $REPO has $AHEAD unpushed commit(s) and $DIRTY uncommitted file(s); they are not in this deploy"; fi

echo "[txt-deploy] $(date '+%F %T') deploying origin/main $(git -C "$TREE" rev-parse --short HEAD) from $TREE"
cd "$TREE"
npm run deploy:here
