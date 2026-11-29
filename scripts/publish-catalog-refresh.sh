#!/usr/bin/env bash
set -euo pipefail

pointer_path=data/catalog-snapshot.json
base=$(git rev-parse HEAD)
test "$(git ls-files -- data/)" = "$pointer_path"

fetch_main() {
  git fetch --no-tags origin main
  main=$(git rev-parse --verify FETCH_HEAD)
}

skip_stale_refresh() {
  local pointer base_pointer captured_at
  echo "::warning::main advanced during collection; skipping this stale refresh."
  echo "### Publication skipped because main advanced during collection" >> "$GITHUB_STEP_SUMMARY"
  echo "changed=false" >> "$GITHUB_OUTPUT"
  if [[ "$GITHUB_EVENT_NAME" == workflow_dispatch ]]; then return; fi

  pointer=$(git rev-parse --verify "$main:$pointer_path")
  if [[ "$GITHUB_EVENT_NAME" == repository_dispatch ]]; then
    base_pointer=$(git rev-parse --verify "$base:$pointer_path")
    if [[ "$pointer" != "$base_pointer" ]]; then
      echo "Another refresh already replaced the requested snapshot." >> "$GITHUB_STEP_SUMMARY"
      return
    fi
  fi
  captured_at=$(git cat-file blob "$pointer" | jq -er '.captured_at | numbers | select(. > 0 and . == floor)')
  if (( $(date +%s) - captured_at < 90 * 60 )); then
    echo "The accepted snapshot is less than 90 minutes old. Waiting for the next hourly refresh." >> "$GITHUB_STEP_SUMMARY"
    return
  fi
  if [[ "$GITHUB_EVENT_NAME" == repository_dispatch ]]; then
    echo "::error::Catalog recovery also lost the publication race; the accepted snapshot is at least 90 minutes old."
    return 1
  fi
  if [[ "$GITHUB_EVENT_NAME" == schedule ]]; then
    gh api --method POST "repos/$GITHUB_REPOSITORY/dispatches" -f event_type=recover_catalog_refresh -f "client_payload[pointer]=$pointer"
    echo "Requested one recovery refresh from current main for the overdue snapshot." >> "$GITHUB_STEP_SUMMARY"
  fi
}

fetch_main
if [[ "$main" != "$base" ]]; then
  skip_stale_refresh
  exit 0
fi

vp node scripts/catalog-snapshot.ts publish-staged "$RUNNER_TEMP/catalog-candidate" "$RUNNER_TEMP/catalog-snapshot"
cp "$RUNNER_TEMP/catalog-snapshot/catalog-snapshot.json" "$pointer_path"
git add "$pointer_path"
git config user.name "github-actions[bot]"
git config user.email "41898282+github-actions[bot]@users.noreply.github.com"
git commit -m "chore(data): refresh provider catalog" \
  --trailer "Kmodels-Refresh-Run: ${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}" \
  --trailer "Kmodels-Refresh-Attempt: ${GITHUB_RUN_ATTEMPT}"
if ! git push origin HEAD:refs/heads/main; then
  fetch_main
  candidate=$(git rev-parse HEAD)
  if [[ "$main" == "$base" ]]; then exit 1; fi
  if [[ "$main" != "$candidate" ]]; then
    skip_stale_refresh
    exit 0
  fi
fi
echo "changed=true" >> "$GITHUB_OUTPUT"
