#!/bin/sh
# Print the commit this merge request branched off from. Fails when it can't be found, so that no check
# compares with nothing and passes. Needs the full history (GIT_DEPTH: "0").
set -eu
: "${CI_MERGE_REQUEST_TARGET_BRANCH_NAME:?not a merge request pipeline}"
T="$CI_MERGE_REQUEST_TARGET_BRANCH_NAME"
git fetch --quiet --no-tags origin "+refs/heads/$T:refs/remotes/origin/$T" >&2
git merge-base "refs/remotes/origin/$T" HEAD
