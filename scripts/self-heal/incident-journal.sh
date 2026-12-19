#!/usr/bin/env bash
set -euo pipefail
mode=$1
file=$2
ref=refs/heads/catalog-incidents
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
# This branch contains only a JSON ledger. Never check it out or execute its contents.
for delay in 0 1 2 4 8; do
  sleep "$delay"
  # An unavailable remote must never initialize an empty ledger.
  remote=$(git ls-remote --refs origin "$ref") || continue
  parent=()
  if [[ -n "$remote" ]]; then
    git fetch -q --depth=1 origin "$ref" || continue
    commit=$(git rev-parse FETCH_HEAD)
    git show "$commit:incidents.json" > "$tmp/state"
    parent=(-p "$commit")
  else
    printf '{"incidents":{},"attempts":{}}\n' > "$tmp/state"
  fi
  if [[ "$mode" == read ]]; then cp "$tmp/state" "$file"; exit 0; fi
  [[ "$mode" == update ]] || exit 2
  vp node scripts/self-heal/incidents.ts apply "$tmp/state" "$file"
  blob=$(git hash-object -w "$tmp/state")
  tree=$(printf '100644 blob %s\tincidents.json\n' "$blob" | git mktree)
  if [[ -n "$remote" && "$tree" == "$(git rev-parse "$commit^{tree}")" ]]; then exit 0; fi
  head=$(git -c user.name=github-actions -c user.email=41898282+github-actions\[bot\]@users.noreply.github.com commit-tree "$tree" "${parent[@]}" -m "Record catalog incident evidence")
  if git push origin "$head:$ref"; then exit 0; fi
done
echo "Could not complete incident history $mode after retries" >&2
exit 1
