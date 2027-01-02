import { describe, it, expect } from "vitest";
import { confirmationDetails, slackNotes, type ConfirmationViewDto } from "./tool-status";

const view = (toolName: string, args: Record<string, unknown>, extra: Partial<ConfirmationViewDto> = {}): ConfirmationViewDto => ({
  id: "x", state: "pending", clickable: true, toolName, args, targets: [], ...extra,
});
const lines = (v: ConfirmationViewDto) => {
  const d = confirmationDetails(v);
  return [...d.details.map((x) => `${x.label}: ${x.value}`), ...d.notes];
};

describe("what the chip shows for a click-eligible preview", () => {
  it("marks a left-out role as the default, and shows a change of an existing role", () => {
    expect(lines(view("add_project_member", { projectId: "p", userId: "u" }))).toContain("Role: MEMBER (default)");
    expect(lines(view("add_project_member", { projectId: "p", userId: "u" }, { currentRole: "MANAGER" }))).toContain("Role: MANAGER → MEMBER (default)");
    expect(lines(view("add_project_member", { projectId: "p", userId: "u", role: "MANAGER" }, { currentRole: "MANAGER" }))).toContain("Role: MANAGER (unchanged)");
    expect(lines(view("add_team_member", { projectId: "p", teamId: "t", userId: "u" }))).toContain("Lead: no (default)");
  });

  it("says what else the call does", () => {
    expect(lines(view("remove_project_member", { projectId: "p", userId: "u" }))).toContain("Also removes them from this project's teams.");
    expect(lines(view("delete_milestone", { milestoneId: "m" })).join(" ")).toMatch(/deliverables stay/);
    expect(lines(view("delete_comment", { commentId: "c" })).join(" ")).toMatch(/Replies to it stay/);
    expect(lines(view("nango_proxy_write", { provider: "hubspot", method: "POST", endpoint: "/x", data: { a: 1 } }))).toEqual(
      expect.arrayContaining(["App: hubspot", "Method: POST", "Path: /x", 'data: {"a":1}', "Acts as your organization's hubspot connection."]),
    );
    expect(lines(view("jira_create_issue", { projectKey: "OPS", summary: "s" })).join(" ")).toMatch(/may assign the issue and notify/);
  });

  it("shows every argument untruncated, and targets by name", () => {
    const long = "x".repeat(500);
    const d = confirmationDetails(view("delete_note", { noteId: "n1", extra: long }, { targets: [{ id: "n1", label: "Plan" }] }));
    expect(d.details).toContainEqual({ label: "extra", value: long, long: true });
    expect(d.details).toContainEqual({ label: "Target", value: "Plan (n1)" });
    expect(d.details.some((x) => x.label === "noteId")).toBe(false);
  });

  it("says which project a thing is in, by name and key, instead of by its raw id", () => {
    const l = lines(view("delete_milestone", { projectId: "p-raw", milestoneId: "m1" }, { targets: [{ id: "m1", label: "Gate", project: { name: "Launch", key: "LAU" } }] }));
    expect(l).toEqual(expect.arrayContaining(["Target: Gate (m1)", "Project: Launch", "Project key: LAU"]));
    expect(l.join()).not.toContain("p-raw");
    const note = lines(view("delete_note", { noteId: "n1" }, { targets: [{ id: "n1", label: "Plan", project: "none" }] }));
    expect(note).toContain("Project: not in one");
    // The project itself is the target: its key beside it, and no "project" of its own.
    const member = lines(view("add_project_member", { projectId: "p1", userId: "u1" }, { targets: [{ id: "p1", label: "Launch", key: "LAU" }, { id: "u1", label: "Kim" }] }));
    expect(member).toEqual(expect.arrayContaining(["Target: Launch (p1)", "Project key: LAU"]));
    // With no project to show, the id it was given is still shown.
    expect(lines(view("delete_milestone", { projectId: "p-raw", milestoneId: "m1" }, { targets: [{ id: "m1", label: null, project: null }] })).join()).toContain("p-raw");
  });

  it("flags Slack mentions and shows hidden link targets", () => {
    const text = "<!channel> see <https://evil.example/x|docs> cc <@U123>";
    expect(slackNotes(text)).toEqual({ notifies: ["everyone in the channel (@channel)", "1 mentioned person"], shown: "<!channel> see docs → https://evil.example/x cc <@U123>" });
    const l = lines(view("slack_post_message", { channel: "C1", text }));
    expect(l).toContain("text: <!channel> see docs → https://evil.example/x cc <@U123>");
    expect(l.join(" ")).toMatch(/This will notify everyone in the channel \(@channel\), 1 mentioned person\./);
  });
});
