#!/usr/bin/env python3
"""Export Linear teams, read-only, to one JSON file per team.

    LINEAR_API_KEY_FILE=~/.config/linear/key python3 export.py --out ./export ENG OPS

The key comes from a file (LINEAR_API_KEY_FILE) or the environment
(LINEAR_API_KEY), never from the command line, where other users of the machine
could read it. Python 3.9+, standard library only. See README.md.
"""
import argparse
import json
import os
import sys
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor

API = "https://api.linear.app/graphql"
PAGE = "pageInfo{hasNextPage endCursor}"
# Connections nested in an issue, and what to read of each.
NESTED = {
    "labels": "id name color parent{name}",
    "comments": "id body createdAt editedAt user{name email} botActor{name} externalUser{name} parent{id}",
    "relations": "id type relatedIssue{id identifier}",
    "inverseRelations": "id type issue{id identifier}",
    "attachments": "id title url",
}
FIRST = {"labels": 20, "comments": 25, "relations": 15, "inverseRelations": 15, "attachments": 10}
ISSUES = """query($t:String!,$after:String){team(id:$t){issues(first:30,after:$after,includeArchived:true,orderBy:createdAt){%s nodes{
 id identifier number title description url priority estimate dueDate createdAt updatedAt startedAt completedAt canceledAt
 archivedAt trashed previousIdentifiers state{name type} assignee{name email} creator{name email} parent{id identifier}
 project{id name} projectMilestone{id name} cycle{number name} %s}}}}""" % (
    PAGE, " ".join("%s(first:%d){%s nodes{%s}}" % (f, FIRST[f], PAGE, sel) for f, sel in NESTED.items()))
TEAM = """query($t:String!){team(id:$t){id key name private issueCount states(first:100){nodes{name type position color}}
 members(first:250){nodes{name email}}}}"""
PROJECT_NESTED = {
    "projectMilestones": "name description targetDate",
    "documents": "id title content url",
    "projectUpdates": "body health createdAt user{name email}",
}
PROJECTS = """query($t:String!,$after:String){team(id:$t){projects(first:10,after:$after,includeArchived:true){%s nodes{
 id name description content url startDate targetDate status{name} lead{name email}
 %s}}}}""" % (PAGE, " ".join("%s(first:50){%s nodes{%s}}" % (f, PAGE, sel) for f, sel in PROJECT_NESTED.items()))


def read_key():
    path = os.environ.get("LINEAR_API_KEY_FILE")
    if path:
        with open(os.path.expanduser(path)) as f:
            return f.read().strip()
    key = os.environ.get("LINEAR_API_KEY", "").strip()
    return key or sys.exit("Set LINEAR_API_KEY_FILE (or LINEAR_API_KEY)")


class Linear:
    def __init__(self, key):
        self.headers = {"Authorization": key, "Content-Type": "application/json"}

    def query(self, query, **variables):
        body = json.dumps({"query": query, "variables": variables}).encode()
        for attempt in range(8):
            try:
                with urllib.request.urlopen(urllib.request.Request(API, body, self.headers), timeout=60) as r:
                    data = json.load(r)
                if data.get("errors"):
                    raise RuntimeError(data["errors"])
                return data["data"]
            except urllib.error.HTTPError as e:
                detail = e.read().decode(errors="replace")[:500]
                if e.code not in (429, 500, 502, 503, 504) and "RATELIMITED" not in detail:
                    raise RuntimeError("Linear answered %d: %s" % (e.code, detail))
            except (urllib.error.URLError, TimeoutError):
                pass
            time.sleep(2 ** attempt)
        raise RuntimeError("Linear did not answer")

    def pages(self, query, path, after=None, **variables):
        out = []
        while True:
            page = self.query(query, after=after, **variables)
            for p in path:
                page = page[p]
            out += page["nodes"]
            if not page["pageInfo"]["hasNextPage"]:
                return out
            after = page["pageInfo"]["endCursor"]

    def finish(self, kind, row, nested):
        """Read the rest of each nested list that didn't fit in its first page."""
        for f, sel in nested.items():
            conn = row[f]
            if conn["pageInfo"]["hasNextPage"]:
                q = "query($i:String!,$after:String){%s(id:$i){%s(first:100,after:$after){%s nodes{%s}}}}" % (kind, f, PAGE, sel)
                conn["nodes"] += self.pages(q, [kind, f], after=conn["pageInfo"]["endCursor"], i=row["id"])
            row[f] = conn["nodes"]

    def export(self, team_id):
        team = self.query(TEAM, t=team_id)["team"]
        team["states"], team["members"] = team["states"]["nodes"], team["members"]["nodes"]
        team["projects"] = self.pages(PROJECTS, ["team", "projects"], t=team_id)
        for p in team["projects"]:
            self.finish("project", p, PROJECT_NESTED)
        # A trashed issue is deleted: Linear removes it for good in 30 days.
        team["issues"] = [i for i in self.pages(ISSUES, ["team", "issues"], t=team_id) if not i.pop("trashed")]
        for issue in team["issues"]:
            self.finish("issue", issue, NESTED)
        team["exportedAt"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
        return team


def main():
    ap = argparse.ArgumentParser(description="Export Linear teams to JSON (read-only).")
    ap.add_argument("teams", nargs="+", help="team keys, e.g. ENG")
    ap.add_argument("--out", default="export", help="folder to write <KEY>.json into")
    args = ap.parse_args()
    api = Linear(read_key())
    ids = {t["key"]: t["id"] for t in api.pages("query($after:String){teams(first:100,after:$after){%s nodes{id key}}}" % PAGE, ["teams"])}
    missing = [k for k in args.teams if k not in ids]
    if missing:
        sys.exit("No such team, or this key can't see it: " + ", ".join(missing))
    os.umask(0o077)  # The files hold everything the team wrote.
    os.makedirs(args.out, exist_ok=True)
    with ThreadPoolExecutor(5) as pool:
        for team in pool.map(lambda k: api.export(ids[k]), args.teams):
            path = os.path.join(args.out, team["key"] + ".json")
            with open(path + ".tmp", "w") as f:
                json.dump(team, f)
            os.replace(path + ".tmp", path)
            print("%s: %d issues, %d comments, %d projects -> %s" % (
                team["key"], len(team["issues"]), sum(len(i["comments"]) for i in team["issues"]), len(team["projects"]), path), flush=True)


if __name__ == "__main__":
    main()
