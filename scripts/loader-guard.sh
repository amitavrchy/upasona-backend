#!/usr/bin/env bash
# Fails if a remote-code loader pattern, an auto-run hook or a committed .env file is present in tracked files.
# Reviewed legitimate uses can be listed (one path per line) in scripts/loader-guard.allow.
set -euo pipefail

fail=0
allow=()
if [ -f scripts/loader-guard.allow ]; then
  while IFS= read -r p; do [ -n "$p" ] && allow+=(":!$p"); done < <(grep -vE '^\s*(#|$)' scripts/loader-guard.allow | tr -d '\r')
fi
excl=(':!scripts/loader-guard.sh' ':!scripts/loader-guard.allow' ':!pnpm-lock.yaml' ':!**/pubspec.lock' ':!**/*.pbxproj' "${allow[@]}")

envs=$(git ls-files | grep -E '(^|/)\.env($|\.)' | grep -vE '\.env\.example$' || true)
if [ -n "$envs" ]; then
  echo "::error::Committed .env file(s): $envs"
  fail=1
fi

bad=$(git ls-files | grep -E '(^|/)(init|config\.bat)$|^\.vscode/(ini|tasks\.json)$|^android/service$' || true)
if [ -n "$bad" ]; then
  echo "::error::Known loader file(s) committed: $bad"
  fail=1
fi

# Bare eval( (not obj.eval like redis.eval), new Function(, atob(process.env...), known loader markers,
# `node init` hooks, editor auto-run tasks, Gradle hook markers and obfuscator output.
pattern='(^|[^.[:alnum:]_$])eval[[:space:]]*\(|new[[:space:]]+Function[[:space:]]*\(|atob\([[:space:]]*process\.env|AUTH_API_KEY|proxyInfo|node[[:space:]]+init([[:space:]]|$|")|"runOn"[[:space:]]*:[[:space:]]*"folderOpen"|allowAutomaticTasks|GIT_ALL_IN_ONE|while\(!!\[\]\)|_0x[0-9a-f]{4,}'
hits=$(git grep -n -I -E "$pattern" -- . "${excl[@]}" | cut -c1-200 || true)
if [ -n "$hits" ]; then
  echo "::error::Remote-code loader pattern found:"
  echo "$hits"
  fail=1
fi

# Code hidden far to the right of a line behind a long run of spaces/tabs.
hidden=$(git grep -n -I -E '[[:space:]]{150,}[^[:space:]]' -- . "${excl[@]}" ':!**/*.svg' ':!docs/openapi.json' | cut -c1-120 || true)
if [ -n "$hidden" ]; then
  echo "::error::Code hidden behind long whitespace:"
  echo "$hidden"
  fail=1
fi

if git ls-files .gitignore | grep -q . && grep -qE '^config\.bat\r?$' .gitignore; then
  echo "::error::.gitignore hides config.bat (loader campaign marker)."
  fail=1
fi

if [ -f package.json ] && git grep -q -E '"node-fetch"' -- package.json; then
  echo "::error::node-fetch must not be a direct dependency (Node has global fetch)."
  fail=1
fi

[ "$fail" -eq 0 ] && echo "loader-guard: clean"
exit "$fail"
