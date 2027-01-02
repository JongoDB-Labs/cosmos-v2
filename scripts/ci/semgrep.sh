#!/bin/sh
# Code scan, in place of CodeQL, which only GitHub can run for us. Findings only report. Fails when it didn't run.
# The rules are fetched at a fixed commit, so a result changes only when we change it.
set -eu
OUT="${1:-reports}"
: "${SEMGREP_RULES_URL:?}" "${SEMGREP_RULES_SHA256:?}"
mkdir -p "$OUT"; rm -f "$OUT/semgrep.json"
R="$(mktemp -d)"
python3 - "$SEMGREP_RULES_URL" "$SEMGREP_RULES_SHA256" "$R" <<'PY'
import hashlib, io, sys, tarfile, urllib.request
url, want, out = sys.argv[1:]
data = urllib.request.urlopen(url, timeout=120).read()
if hashlib.sha256(data).hexdigest() != want:
    sys.exit("the rules are not the pinned ones")
with tarfile.open(fileobj=io.BytesIO(data)) as t:
    keep = [m for m in t.getmembers() if m.name.split("/")[1:2] in (["javascript"], ["typescript"])
            and m.isfile() and m.name.endswith((".yaml", ".yml")) and ".test." not in m.name]
    t.extractall(out, members=keep, filter="data")
PY
RC=0
semgrep scan --config "$R" --metrics=off --disable-version-check --quiet --json-output="$OUT/semgrep.json" . > /dev/null || RC=$?
[ "$RC" = 0 ] || { echo "semgrep did not run to completion (exit $RC)"; exit 2; }
python3 - "$OUT/semgrep.json" <<'PY'
import collections, json, sys
d = json.load(open(sys.argv[1]))
bad = [e for e in d["errors"] if e.get("level") == "error"]
n = sum(p.endswith((".ts", ".tsx", ".js", ".jsx", ".mjs", ".mts")) for p in d["paths"]["scanned"])
for e in bad[:20]:
    print("semgrep error:", e.get("type"), e.get("path", ""))
if bad or n < 1000:
    sys.exit(f"semgrep did not cover the code: {len(bad)} error(s), {n} file(s) scanned")
print(f"{n} files scanned, {len(d['errors'])} file(s) partly read, {len(d['results'])} finding(s), report only:")
for (sev, rule), c in sorted(collections.Counter((r["extra"]["severity"], r["check_id"].split(".")[-1]) for r in d["results"]).items()):
    print(f"  {sev:8} {c:4}  {rule}")
PY
