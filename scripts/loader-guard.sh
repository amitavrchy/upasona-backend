#!/usr/bin/env bash
# Fails if a remote-code loader pattern or a committed .env file is present in tracked files.
set -euo pipefail

fail=0

envs=$(git ls-files | grep -E '(^|/)\.env($|\.)' | grep -vE '\.env\.example$' || true)
if [ -n "$envs" ]; then
  echo "::error::Committed .env file(s): $envs"
  fail=1
fi

# Bare eval( (not obj.eval like redis.eval), new Function(, atob(process.env...), known loader markers.
pattern='(^|[^.[:alnum:]_$])eval[[:space:]]*\(|new[[:space:]]+Function[[:space:]]*\(|atob\([[:space:]]*process\.env|AUTH_API_KEY|proxyInfo'
hits=$(git grep -n -I -E "$pattern" -- \
  'src' 'test' 'scripts' 'deploy' 'drizzle' '*.js' '*.mjs' '*.cjs' '*.ts' 'package.json' \
  ':!scripts/loader-guard.sh' ':!pnpm-lock.yaml' | cut -c1-200 || true)
if [ -n "$hits" ]; then
  echo "::error::Remote-code loader pattern found:"
  echo "$hits"
  fail=1
fi

if git grep -q -E '"node-fetch"' -- package.json; then
  echo "::error::node-fetch must not be a direct dependency (Node has global fetch)."
  fail=1
fi

[ "$fail" -eq 0 ] && echo "loader-guard: clean"
exit "$fail"
