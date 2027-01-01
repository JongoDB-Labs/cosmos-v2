#!/usr/bin/env python3
"""Send an exported Linear team to a Cosmos instance, a slice at a time.

    COSMOS_API_KEY_FILE=~/.config/cosmos/key python3 send.py export/ENG.json \\
        --url https://cosmos.example.com --org <org-uuid> --key ENG --name "Linear: Engineering"

Without --commit it only reports what would happen. The Cosmos key comes from a
file (COSMOS_API_KEY_FILE) or the environment (COSMOS_API_KEY), never from the
command line. Python 3.9+, standard library only. See README.md.
"""
import argparse
import json
import os
import sys
import time
import urllib.error
import urllib.request

MAX_BYTES = 3_000_000  # well under the server's 8 MB
MAX_ISSUES = 50
ISSUE_FIELDS = (
    "id identifier number title description url priority estimate dueDate createdAt updatedAt startedAt completedAt canceledAt "
    "archivedAt previousIdentifiers state assignee creator parent project projectMilestone cycle labels comments relations "
    "inverseRelations attachments").split()


def read_key():
    path = os.environ.get("COSMOS_API_KEY_FILE")
    if path:
        with open(os.path.expanduser(path)) as f:
            return f.read().strip()
    return os.environ.get("COSMOS_API_KEY", "").strip() or sys.exit("Set COSMOS_API_KEY_FILE (or COSMOS_API_KEY)")


def nodes(v):
    return v["nodes"] if isinstance(v, dict) and "nodes" in v else v


def slices(rows, max_rows):
    batch, size = [], 0
    for row in rows:
        n = len(json.dumps(row))
        if batch and (size + n > MAX_BYTES or len(batch) >= max_rows):
            yield batch
            batch, size = [], 0
        batch.append(row)
        size += n
    if batch:
        yield batch


def post(url, token, body):
    data = json.dumps(body).encode()
    headers = {"Authorization": "Bearer " + token, "Content-Type": "application/json", "User-Agent": "cosmos-linear-import"}
    for attempt in range(6):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, data, headers), timeout=300) as r:
                return json.load(r)
        except urllib.error.HTTPError as e:
            detail = e.read().decode(errors="replace")[:1500]
            if e.code not in (429, 502, 503, 504):
                sys.exit("Cosmos answered %d: %s" % (e.code, detail))
            wait = int(e.headers.get("Retry-After") or 2 ** attempt)
        except (urllib.error.URLError, TimeoutError):
            wait = 2 ** attempt
        # Safe to send again: what a slice already wrote is recognised.
        time.sleep(wait)
    sys.exit("Cosmos did not answer")


def add(total, report):
    for k, v in report.items():
        if isinstance(v, dict) and k != "project":
            for name, n in v.items():
                total.setdefault(k, {}).setdefault(name, 0)
                total[k][name] += n
        elif isinstance(v, list):
            total.setdefault(k, []).extend(x for x in v if x not in total[k])


def main():
    ap = argparse.ArgumentParser(description="Import an exported Linear team into Cosmos.")
    ap.add_argument("file")
    ap.add_argument("--url", required=True, help="the instance, e.g. https://cosmos.example.com")
    ap.add_argument("--org", required=True, help="organization id")
    ap.add_argument("--key", required=True, help="key for the new project")
    ap.add_argument("--name", required=True, help="name for the new project")
    ap.add_argument("--visibility", choices=["members", "org"], help="default: members if the Linear team is private, else org")
    ap.add_argument("--labels", choices=["catalog", "field"], help="default: field for a members-only project, else catalog")
    ap.add_argument("--people", help="JSON file mapping Linear emails to Cosmos emails")
    ap.add_argument("--skip-documents", action="store_true")
    ap.add_argument("--commit", action="store_true", help="write; without it, only report")
    args = ap.parse_args()

    with open(args.file) as f:
        team = json.load(f)
    people = {}
    if args.people:
        with open(args.people) as f:
            people = json.load(f)
    private = args.visibility == "members" if args.visibility else bool(team.get("private"))
    base = {
        "mode": "commit" if args.commit else "validate",
        "project": {"key": args.key, "name": args.name, "teamScopedAccess": private},
        "team": {"id": team["id"], "key": team["key"], "states": nodes(team["states"]), "members": nodes(team["members"])},
        "people": people,
    }
    if args.labels:
        base["labels"] = args.labels
    issues = [{k: i[k] for k in ISSUE_FIELDS if k in i} for i in team["issues"]]
    projects = [{k: nodes(v) for k, v in p.items()} for p in team.get("projects", [])]
    # Oldest first, so numbers go in the order they were given.
    issues.sort(key=lambda i: i["number"])
    steps = [("items", "issues", issues, MAX_ISSUES), ("relations", "issues", [dict(i, comments=[]) for i in issues], 200)]
    if not args.skip_documents:
        steps.append(("documents", "projects", projects, 10))

    url = "%s/api/v1/orgs/%s/import/linear" % (args.url.rstrip("/"), args.org)
    token, total, project = read_key(), {}, None
    for step, field, rows, max_rows in steps:
        done = 0
        for batch in slices(rows, max_rows):
            report = post(url, token, {**base, "step": step, field: batch})
            project = report["project"]
            add(total, report)
            done += len(batch)
            print("%s %d/%d" % (step, done, len(rows)), file=sys.stderr, flush=True)
    print(json.dumps({"team": team["key"], "mode": base["mode"], "membersOnly": private, "project": project and {"id": project["id"], "key": project["key"]}, **total}, indent=2))
    sys.exit(1 if total.get("errors") else 0)


if __name__ == "__main__":
    main()
