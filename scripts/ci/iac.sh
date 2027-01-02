#!/bin/sh
# Dockerfile and compose checks. Findings only report. Fails when a tool didn't run. Runs in the Checkov image.
set -eu
OUT="${1:-reports}"; HADOLINT="${HADOLINT_BIN:-hadolint}"
mkdir -p "$OUT"; rm -rf "$OUT/hadolint.sarif" "$OUT/checkov.sarif" "$OUT/checkov"
"$HADOLINT" --no-fail --format sarif Dockerfile > "$OUT/hadolint.sarif"
checkov --directory . --soft-fail --quiet --compact --output sarif --output json --output-file-path "$OUT/checkov" > /dev/null
mv "$OUT/checkov/results_sarif.sarif" "$OUT/checkov.sarif"
python3 - "$OUT" <<'PY'
import json, shutil, sys
for tool in ("hadolint", "checkov"):
    runs = json.load(open(f"{sys.argv[1]}/{tool}.sarif"))["runs"]
    if not runs:
        sys.exit(f"{tool} left an empty report")
    print(f"{tool}: {sum(len(r['results']) for r in runs)} finding(s), report only")
# The SARIF names only what failed; the JSON also counts what was checked.
d = json.load(open(f"{sys.argv[1]}/checkov/results_json.json"))
n = sum(r.get("summary", {}).get("passed", 0) + r.get("summary", {}).get("failed", 0) for r in (d if isinstance(d, list) else [d]))
if not n:
    sys.exit("checkov checked nothing")
print(f"checkov: {n} check(s) ran")
shutil.rmtree(f"{sys.argv[1]}/checkov")
PY
