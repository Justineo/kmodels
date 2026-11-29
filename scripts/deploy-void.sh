#!/usr/bin/env bash
set -euo pipefail

vp exec void connect "$VOID_API_URL" --no-login

# Void writes a uniquely named JSONL file per deployment, even on failure.
export LC_ALL=C
shopt -s nullglob
deploy_logs() { printf '%s\n' "$HOME"/.void/logs/deploy-*.jsonl; }
before=$(deploy_logs)
if vp run deploy; then
  exit 0
else
  status=$?
fi

log=$(comm -13 <(printf '%s\n' "$before") <(deploy_logs))
if [[ -f "$log" ]] && jq -es '
  last | .msg == "deploy_end" and .lvl == "error" and .ok == false and
    (.err.message | startswith("github-oidc: OIDC token exchange failed (409): {\"error\":\"oidc sha is not the current branch head\"}"))
' "$log" >/dev/null; then
  echo "stale=true" >> "$GITHUB_OUTPUT"
fi
exit "$status"
