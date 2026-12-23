#!/usr/bin/env bash
set -euo pipefail
# A receipt is uploaded only after Void accepts the revision. Audits can still
# be running or individually unavailable when a review starts.
root=$1
api="repos/$GITHUB_REPOSITORY"
runs=$(gh api "$api/actions/workflows/void-deploy.yml/runs?branch=main&per_page=30")
while read -r id revision; do
  artifacts=$(gh api "$api/actions/runs/$id/artifacts?per_page=100")
  attempt=$(jq -r --arg prefix "catalog-deployment-$id-attempt-" '
    [.artifacts[] | select(.expired == false) | .name | select(startswith($prefix))
     | ltrimstr($prefix) | select(test("^[1-9][0-9]*$")) | tonumber] | max // empty' <<< "$artifacts")
  [[ -n "$attempt" ]] || continue
  gh run download "$id" -n "catalog-deployment-$id-attempt-$attempt" -D "$root"
  gh api -H "Accept: application/vnd.github.raw+json" "$api/contents/data/catalog-snapshot.json?ref=$revision" > "$root/catalog-snapshot.json"
  digest=$(shasum -a 256 "$root/catalog-snapshot.json" | cut -d' ' -f1)
  jq -e --arg id "$id" --argjson attempt "$attempt" --arg sha "$revision" --arg digest "$digest" '
    .run_id == $id and .run_attempt == $attempt and .revision == $sha and .snapshot_sha256 == $digest
  ' "$root/deployment.json" >/dev/null
  audits="publication-audits-$id-$attempt"
  if [[ ${2:-} != --receipt-only ]] && jq -e --arg name "$audits" 'any(.artifacts[]; .name == $name and .expired == false)' <<< "$artifacts" >/dev/null; then
    gh run download "$id" -n "$audits" -D "$root"
  fi
  echo "$id"
  exit 0
done < <(jq -r '.workflow_runs[] | select(.head_branch == "main") | [.id,.head_sha] | @tsv' <<< "$runs")
echo "No recent main deployment has a receipt" >&2
exit 1
