#!/bin/sh
# Secret scan of the full history of every branch and tag, as on GitHub. Any finding fails.
# The report holds only the rule, the commit and the line: gitleaks --redact leaves a secret in place when the
# commit message or the file name repeats it.
set -eu
OUT="${1:-reports}"
mkdir -p "$OUT"; rm -f "$OUT/gitleaks.json"
T="$(mktemp)"
printf '%s\n' '[{{ range $i, $f := . }}{{ if $i }},{{ end }}' \
  '  {"rule": {{ quote $f.RuleID }}, "commit": {{ quote $f.Commit }}, "line": {{ $f.StartLine }}}{{ end }}' ']' > "$T"
[ "$(git rev-parse --is-shallow-repository)" = false ] || { echo "the history is not complete"; exit 2; }
RC=0
gitleaks git . --no-banner --no-color --redact --exit-code 3 --report-format template --report-template "$T" \
  --report-path "$OUT/gitleaks.json" 2> "$T.log" || RC=$?
cat "$T.log"
# When git can't read the repo, gitleaks scans nothing and calls it clean.
grep -qE '(^|[^0-9])[1-9][0-9]* commits scanned' "$T.log" || { echo "gitleaks scanned no commits"; exit 2; }
# When git stops halfway, gitleaks logs an error and still calls the rest clean.
! grep -q " ERR " "$T.log" || { echo "gitleaks did not scan everything"; exit 2; }
case "$RC" in 0|3) ;; *) echo "gitleaks did not run to completion (exit $RC)"; exit 2 ;; esac
[ "$(head -c 1 "$OUT/gitleaks.json")" = "[" ] && [ "$(tail -n 1 "$OUT/gitleaks.json")" = "]" ] || { echo "gitleaks left no complete report"; exit 2; }
if [ "$RC" = 3 ]; then echo "SECRET FOUND. Rule, commit and line (look at the commit locally):"; cat "$OUT/gitleaks.json"; exit 1; fi
echo "PASS: no secret found"
