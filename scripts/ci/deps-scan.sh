#!/bin/sh
# Known vulnerabilities in our packages. OSV reports, Trivy reports High and up, Trivy blocks on Critical.
# Runs in the Trivy image; .trivyignore holds the accepted risks.
set -eu
OUT="${1:-reports}"; OSV="${OSV_BIN:-osv-scanner}"
mkdir -p "$OUT"; rm -f "$OUT/osv.json" "$OUT/trivy-fs.json"
RC=0
"$OSV" scan source --lockfile=package-lock.json --format=json --output-file="$OUT/osv.json" || RC=$?
# 0 = nothing found, 1 = findings, which only report. Anything else: it did not run.
case "$RC" in 0|1) ;; *) echo "osv-scanner did not run to completion (exit $RC)"; exit 2 ;; esac
grep -q '"results"' "$OUT/osv.json" || { echo "osv-scanner left no report"; exit 2; }

trivy fs . --quiet --scanners vuln,secret --severity HIGH,CRITICAL --format json --output "$OUT/trivy-fs.json" --exit-code 0
# Reading the report back proves it is complete; the lock file must be in it.
trivy convert --quiet --format table "$OUT/trivy-fs.json" > /dev/null
grep -q '"Target": "package-lock.json"' "$OUT/trivy-fs.json" || { echo "Trivy did not look at package-lock.json"; exit 2; }
RC=0
trivy fs . --quiet --scanners vuln --severity CRITICAL --format table --exit-code 3 || RC=$?
case "$RC" in 0) echo "PASS: no Critical" ;; 3) echo "FAIL: a package has a Critical vulnerability"; exit 1 ;; *) echo "Trivy did not run to completion (exit $RC)"; exit 2 ;; esac
