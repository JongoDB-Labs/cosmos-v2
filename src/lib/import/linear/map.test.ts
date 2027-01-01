import { describe, expect, it } from "vitest";
import { LinearIssue } from "@/lib/openapi/schemas/linear-import";
import { describe as describeIssue, displayName, fingerprint, labelNames, mapComment, mapIssue, originalRecord, otherTeamRefs, statusColumns, uploadCount } from "./map";

const issue = (over: Record<string, unknown> = {}) =>
  LinearIssue.parse({
    id: "i1", identifier: "ACME-7", number: 7, title: "Fit the door", description: "Body", url: "https://linear.app/acme/issue/ACME-7",
    priority: 2, createdAt: "2026-01-02T03:04:05.000Z", updatedAt: "2026-02-02T03:04:05.000Z", state: { name: "In Review", type: "started" },
    ...over,
  });
const nobody = { assigneeId: null, creatorKnown: true };

describe("Linear → Cosmos mapping", () => {
  it("orders states by type then position, and gives each its own status", () => {
    expect(
      statusColumns([
        { name: "Canceled", type: "canceled", position: 0 }, { name: "In Review", type: "started", position: 2 },
        { name: "Done", type: "completed", position: 1 }, { name: "In Progress", type: "started", position: 1 },
        { name: "Duplicate", type: "duplicate", position: 9 }, { name: "Backlog", type: "backlog", position: 5 },
      ]).map((c) => [c.key, c.category]),
    ).toEqual([
      ["backlog", "TODO"], ["in-progress", "IN_PROGRESS"], ["in-review", "IN_PROGRESS"], ["done", "DONE"],
      ["cancelled", "CANCELLED"], ["duplicate", "CANCELLED"],
    ]);
  });

  it("maps each priority, and says so in the text when Linear had none", () => {
    expect([0, 1, 2, 3, 4].map((priority) => mapIssue(issue({ priority }), nobody).priority)).toEqual(["MEDIUM", "CRITICAL", "HIGH", "MEDIUM", "LOW"]);
    expect(mapIssue(issue({ priority: 0 }), nobody).description).toContain("No priority was set in Linear");
    expect(mapIssue(issue({ priority: 3 }), nobody).description).not.toContain("No priority");
  });

  it("sets an end date on finished work only", () => {
    const at = "2026-02-01T00:00:00.000Z";
    expect(mapIssue(issue({ state: { name: "Done", type: "completed" }, completedAt: at }), nobody).completedAt?.toISOString()).toBe(at);
    expect(mapIssue(issue({ state: { name: "Canceled", type: "canceled" }, canceledAt: at, completedAt: at }), nobody).completedAt).toBeNull();
  });

  it("names a grouped label with its group and folds case variants", () => {
    expect(labelNames(issue({ labels: [{ name: "Design", parent: { name: "Owner" } }, { name: "ui" }, { name: "UI" }] }))).toEqual(["Owner: Design", "UI"]);
  });

  it("names other teams' issues by number only, both ways round, and leaves its own team's to links", () => {
    const refs = otherTeamRefs(
      issue({
        parent: { id: "p", identifier: "OPS-1" },
        relations: [
          { id: "r1", type: "blocks", relatedIssue: { id: "a", identifier: "OPS-2" } },
          { id: "r2", type: "blocks", relatedIssue: { id: "b", identifier: "ACME-9" } },
        ],
        inverseRelations: [{ id: "r3", type: "blocks", issue: { id: "c", identifier: "OPS-3" } }],
      }),
    );
    expect(refs).toEqual(["Parent (in Linear): OPS-1", "Blocks (in Linear): OPS-2", "Blocked by (in Linear): OPS-3"]);
  });

  it("links the original and its attachments, and only to web addresses", () => {
    const text = describeIssue(issue({ attachments: [{ title: "Spec [v2]", url: "https://example.com/a(b)" }, { title: "x", url: "javascript:alert(1)" }] }), true);
    expect(text).toContain("[ACME-7](https://linear.app/acme/issue/ACME-7)");
    expect(text).toContain("[Spec \\[v2\\]](https://example.com/a%28b%29)");
    expect(text).not.toContain("javascript:");
  });

  it("never publishes an email address", () => {
    const who = { name: "sam@example.com", email: "sam@example.com" };
    const i = issue({ creator: who, assignee: who, comments: [{ id: "c", body: "hi", createdAt: "2026-01-02T03:04:05.000Z", user: who }] });
    const out = JSON.stringify([describeIssue(i, false), originalRecord(i), mapComment(i.comments[0], null)]);
    expect(out).toContain("sam");
    expect(out).not.toContain("@example.com");
    expect(displayName(null)).toBe("someone");
  });

  it("counts files that only open at Linear", () => {
    expect(uploadCount(issue({ description: "![a](https://uploads.linear.app/1)", attachments: [{ url: "https://uploads.linear.app/2" }] }))).toBe(2);
  });

  it("changes the fingerprint for every field it covers, and not for label order or case", () => {
    const f = {
      title: "t", description: "d", columnKey: "todo", priority: "LOW", assigneeId: null, storyPoints: 1, dueDate: null,
      actualStart: null, completedAt: null, labels: ["a", "b"], custom: { x: "1" },
    };
    const same = fingerprint(f);
    expect(fingerprint({ ...f, labels: ["B", "a"], custom: { x: "1", y: undefined } })).toBe(same);
    const day = new Date(0);
    for (const change of [
      { title: "u" }, { description: "e" }, { columnKey: "done" }, { priority: "HIGH" }, { assigneeId: "u" }, { storyPoints: 2 },
      { dueDate: day }, { actualStart: day }, { completedAt: day }, { labels: ["a"] }, { custom: { x: "2" } },
    ]) expect(fingerprint({ ...f, ...change }), JSON.stringify(change)).not.toBe(same);
  });
});
