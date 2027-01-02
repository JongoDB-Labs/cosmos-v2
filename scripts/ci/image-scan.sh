#!/bin/sh
# Vulnerabilities and secrets in the app image: High and up reported, Critical blocks. As on GitHub.
# $1 is the image by digest, so this is exactly the one image-build pushed.
set -eu
IMAGE="$1"; OUT="${2:-reports}"
case "$IMAGE" in *@sha256:????????????????????????????????????????????????????????????????) ;; *) echo "image-scan needs an image digest"; exit 2 ;; esac
mkdir -p "$OUT"; rm -f "$OUT/trivy-image.json"
trivy image "$IMAGE" --quiet --scanners vuln,secret --severity HIGH,CRITICAL --format json --output "$OUT/trivy-image.json" --exit-code 0
trivy convert --quiet --format table "$OUT/trivy-image.json" > /dev/null
tr -d ' \n' < "$OUT/trivy-image.json" | grep -q "\"RepoDigests\":\[[^]]*${IMAGE##*@}" || { echo "the report is not about $IMAGE"; exit 2; }
RC=0
trivy image "$IMAGE" --quiet --scanners vuln,secret --severity CRITICAL --format table --exit-code 3 || RC=$?
case "$RC" in 0) echo "PASS: no Critical" ;; 3) echo "FAIL: the image has a Critical finding"; exit 1 ;; *) echo "Trivy did not run to completion (exit $RC)"; exit 2 ;; esac
