#!/usr/bin/env bash
# Fails on suspicious install scripts, non-registry lockfile sources, enabled dependency builds
# and (on PRs) unreviewed new direct deps.
set -euo pipefail
fail=0
if node -e 'const s=require("./package.json").scripts||{};process.exit(Object.entries(s).some(([k,v])=>/^(pre|post)?install$|^prepare$/.test(k)||/(curl|wget|powershell|iwr|base64|\beval\b|nc\s|bash\s+-c|\|\s*(sh|bash))/i.test(v))?1:0)'; then :; else
  echo "::error::package.json has install hooks or suspicious commands in scripts"; fail=1; fi
if node -e 'const p=require("./package.json").pnpm||{};process.exit((p.onlyBuiltDependencies||[]).length?1:0)'; then :; else
  echo "::error::package.json allows dependency build scripts; review before enabling"; fail=1; fi
if grep -nE "tarball:|git\+|codeload\.github|resolution: \{(repo|type: (git|directory))" pnpm-lock.yaml; then
  echo "::error::lockfile resolves packages outside the npm registry"; fail=1; fi
if [ -f pnpm-workspace.yaml ] && grep -nE "^\s+[a-z@][^:]*: true" pnpm-workspace.yaml; then
  echo "::error::pnpm-workspace.yaml allows dependency build scripts; review before enabling"; fail=1; fi
if [ -n "${BASE_REF:-}" ]; then
  git fetch -q --depth=1 origin "$BASE_REF"
  git show "origin/$BASE_REF:package.json" > /tmp/base-package.json
  added=$(node -e 'const b=require("/tmp/base-package.json"),h=require("./package.json");const d=o=>Object.keys({...o.dependencies,...o.devDependencies});const bs=new Set(d(b));console.log(d(h).filter(x=>!bs.has(x)).join(" "))')
  if [ -n "$added" ]; then
    echo "New direct dependencies: $added" | tee -a "${GITHUB_STEP_SUMMARY:-/dev/null}"
    if [ "${DEPS_REVIEWED:-false}" != "true" ]; then
      echo "::error::new dependencies need a maintainer review: add the 'deps-reviewed' label to the PR"; fail=1; fi
  fi
fi
exit $fail
