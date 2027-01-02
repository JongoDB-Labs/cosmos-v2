#!/bin/sh
# A breaking change to the public API spec fails, unless the merge request has the api-breaking label.
set -eu
SPEC=openapi/cosmos-v1.json
if [ "${CI_PIPELINE_SOURCE:-}" != merge_request_event ]; then echo "not an MR: nothing to compare"; exit 0; fi
BASE="$(sh scripts/ci/mr-base.sh)"
B="$(mktemp)"
git show "$BASE:$SPEC" > "$B"
RC=0
"${OASDIFF_BIN:-oasdiff}" breaking "$B" "$SPEC" --fail-on ERR || RC=$?
case "$RC" in
  0) echo "PASS: no breaking change since $BASE" ;;
  1) case ",${CI_MERGE_REQUEST_LABELS:-}," in
       *,api-breaking,*) echo "WAIVED: breaking change allowed by the api-breaking label" ;;
       *) echo "FAIL: breaking API change"; exit 1 ;;
     esac ;;
  *) echo "oasdiff did not run to completion (exit $RC)"; exit 2 ;;
esac
