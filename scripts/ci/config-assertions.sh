#!/usr/bin/env bash
# The config-assertions checks of .github/workflows/security.yml, for GitLab. Writes what it found to $1.
# Where GitHub compares with the tip of the base branch, this compares with the commit the branch split off from.
set -euo pipefail
OUT="${1:-reports}"; mkdir -p "$OUT"; LOG="$OUT/config-asserts.txt"; : > "$LOG"
say() { echo "$@" | tee -a "$LOG"; }

# .github stays in the repo until the switch, so its own pin check stays too.
UNPINNED="$(grep -rnE 'uses:' .github/ | sed -E 's/#.*$//' | grep -vE 'TODO-PIN' \
  | grep -nE 'uses:.*@(v[0-9]|main|master)([^0-9a-zA-Z]|$)' || true)"
if [ -n "$UNPINNED" ]; then say "FAIL: unpinned action refs found (must be @<40-char-sha>):"; say "$UNPINNED"; exit 1; fi
say "PASS: all actions SHA-pinned"

version() { grep -m1 -oE '"version": "[0-9]+\.[0-9]+\.[0-9]+"' | grep -oE '[0-9]+\.[0-9]+\.[0-9]+'; }
PKG="$(version < package.json)"
MAX="$(grep -oE 'version: "[0-9]+\.[0-9]+\.[0-9]+"' src/lib/changelog.ts | grep -oE '[0-9]+\.[0-9]+\.[0-9]+' | sort -t. -k1,1n -k2,2n -k3,3n | tail -1)"
if [ "$PKG" != "$MAX" ]; then say "FAIL: newest CHANGELOG entry ($MAX) != package.json version ($PKG) - every release must add a Whats-new entry"; exit 1; fi
say "PASS: newest CHANGELOG entry matches $PKG"

if [ "${CI_PIPELINE_SOURCE:-}" = merge_request_event ]; then
  BASE="$(sh scripts/ci/mr-base.sh)"
  git show "$BASE:package.json" > "$OUT/base-package.json"
  DIFF="$(git diff --name-only "$BASE" HEAD -- src prisma public plugins plugins.lock.json Dockerfile next.config.ts package.json package-lock.json)"
  CHANGED="$(echo "$DIFF" | grep -vE '(\.test\.[tj]sx?|\.spec\.[tj]sx?|__tests__/)' || true)"
  BASE_V="$(version < "$OUT/base-package.json")"
  if [ -z "$CHANGED" ]; then say "PASS: no shippable paths changed - version bump not required"
  elif [ "$PKG" = "$BASE_V" ]; then
    say "FAIL: shippable files changed but package.json is still $BASE_V."
    say "      Merging this would create no tag, so no release and no image would be built."
    say "      Run: npm run release:bump <next-version>, and add the matching src/lib/changelog.ts entry."
    say "      Changed: $(echo "$CHANGED" | tr '\n' ' ')"
    exit 1
  else say "PASS: version bumped $BASE_V -> $PKG for a shippable change"; fi

  BASE_PACKAGE="$OUT/base-package.json" node -e '
    const fs = require("fs");
    const deps = (f) => { const j = JSON.parse(fs.readFileSync(f, "utf8"));
      return { ...(j.dependencies || {}), ...(j.devDependencies || {}) }; };
    const base = deps(process.env.BASE_PACKAGE);
    const head = deps("package.json");
    // Range prefixes are irrelevant here; only the numbers matter.
    const nums = (v) => (String(v).match(/\d+/g) || []).map(Number);
    const wentDown = (a, b) => { const x = nums(a), y = nums(b);
      for (let i = 0; i < Math.max(x.length, y.length); i++) {
        const p = x[i] ?? 0, q = y[i] ?? 0;
        if (p !== q) return p < q;
      } return false; };
    const bad = [];
    for (const [pkg, v] of Object.entries(head)) {
      if (base[pkg] && v !== base[pkg] && wentDown(v, base[pkg])) {
        bad.push(`${pkg}: ${base[pkg]} -> ${v}`);
      }
    }
    if (bad.length) {
      console.error("FAIL: dependency version(s) moved backwards vs the base branch:");
      for (const b of bad) console.error("      " + b);
      console.error("");
      console.error("      If this was not deliberate it is almost certainly the release:bump");
      console.error("      trap: run `node scripts/plugins/sync.mjs --clean` before editing");
      console.error("      package.json, and never `git add -A` after `npm run release:bump`.");
      console.error("      Restore the higher version and commit only the files you meant to.");
      process.exit(1);
    }
    console.log("PASS: no dependency moved backwards");
  ' 2>&1 | tee -a "$LOG"
  rm -f "$OUT/base-package.json"
else
  say "not an MR: version bump and dependency direction not compared"
fi

if grep -nE 'E2E_TEST_AUTH:\s*"?1"?' .github/workflows/release.yml; then say "FAIL: E2E_TEST_AUTH=1 set in release.yml (prod publish path)"; exit 1; fi
say "PASS: E2E_TEST_AUTH not enabled in release path"
if grep -qE 'ENV[[:space:]].*NODE_ENV=production' Dockerfile; then say "PASS: Dockerfile pins NODE_ENV=production (testenv route inert)"
else say "WARN: Dockerfile does not pin NODE_ENV=production"; fi

node scripts/ci/check-gitlab-pipeline.mjs 2>&1 | tee -a "$LOG"
npm run check:control-coverage
