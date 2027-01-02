import { readFileSync } from "node:fs";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ApprovalView } from "@/lib/mcp/approvals.server";
import { MCP_TOOLS, toolDefinition } from "@/lib/mcp/catalog";
import { ApprovalCard } from "./approval-card";
import { approvalWords } from "./approval-words";

const post = vi.hoisted(() => vi.fn());
const refresh = vi.hoisted(() => vi.fn());
vi.mock("@/lib/query/json-fetcher", () => ({ jsonFetch: post }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

const view: ApprovalView = {
  id: "a1", clientName: "Claude Code", orgName: "Acme", orgSlug: "acme", status: "PENDING", tool: "delete_work_item", args: { itemId: "i" },
  targetCount: 1, targets: [{ id: "i", label: "ACME-4 Old idea" }], names: {}, facts: {}, result: null, problem: null, expiresAt: "2027-01-01T00:00:00Z", seen: "h".repeat(64),
};
/** Approve wakes half a second after the page appears. */
const approve = async () => {
  await waitFor(() => expect(screen.getByRole("button", { name: "Approve" })).toBeEnabled());
  fireEvent.click(screen.getByRole("button", { name: "Approve" }));
};
const show = (over: Partial<ApprovalView> = {}) => render(<ApprovalCard view={{ ...view, ...over }} />);
beforeEach(() => { post.mockReset(); refresh.mockReset(); });

describe("ApprovalCard", () => {
  it("says who asks, what goes, and that it can't be undone, and sends what was shown", async () => {
    post.mockResolvedValue({ outcome: "done" });
    show();
    expect(screen.getByText("Claude Code")).toBeInTheDocument();
    expect(screen.getByText("ACME-4 Old idea")).toBeInTheDocument();
    expect(screen.getByText(/can't be undone/)).toBeInTheDocument();
    await approve();
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Done"));
    expect(JSON.parse(post.mock.calls[0][1].body)).toEqual({ decision: "approve", seen: view.seen });
  });

  it("says a thing can't be seen rather than hiding it, and counts what isn't listed", () => {
    show({ tool: "bulk_update_work_items", args: { priority: "LOW" }, targetCount: 60, targets: [{ id: "1", label: null }, { id: "2", label: "ACME-2 B" }] });
    expect(screen.getByRole("heading")).toHaveTextContent("Change 60 work items?");
    expect(screen.getByText(/you can't open/)).toBeInTheDocument();
    expect(screen.getByText("and 58 more")).toBeInTheDocument();
    expect(screen.getByText("Priority becomes low")).toBeInTheDocument();
  });

  it("asks again when it changed meanwhile, without acting", async () => {
    post.mockResolvedValue({ outcome: "changed" });
    show();
    await approve();
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("changed while you were looking"));
    expect(refresh).toHaveBeenCalled();
    await waitFor(() => expect(screen.getByRole("button", { name: "Approve" })).toBeEnabled());
  });

  it("offers no Approve when part of it can't be shown, and still lets it be turned down", () => {
    show({ problem: "Part of this is gone." });
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
    expect(screen.getByRole("button", { name: "Don't allow" })).toBeEnabled();
    expect(screen.getByRole("alert")).toHaveTextContent("Part of this is gone.");
  });

  it("doesn't take a click meant for what was there before: not at first, nor just after coming back to it", () => {
    vi.useFakeTimers();
    try {
      show();
      const button = screen.getByRole("button", { name: "Approve" });
      fireEvent.click(button);
      expect(post).not.toHaveBeenCalled();
      expect(screen.getByRole("button", { name: "Don't allow" })).toBeEnabled();
      act(() => { vi.advanceTimersByTime(499); });
      expect(button).toBeDisabled();
      act(() => { vi.advanceTimersByTime(1); });
      expect(button).toBeEnabled();
      act(() => { window.dispatchEvent(new Event("focus")); });
      expect(button).toBeDisabled();
      act(() => { vi.advanceTimersByTime(500); });
      expect(button).toBeEnabled();
    } finally { vi.useRealTimers(); }
  });

  it("puts a person's sign-in address on a line of its own, and says when the name isn't theirs alone", () => {
    show({ tool: "remove_team_member", args: {}, targets: [{ id: "u", label: "Dana Lee", person: { email: "mallory@else.test", sameName: true, mixedAlphabets: true } }] });
    expect(screen.getByText("Dana Lee")).toBeInTheDocument();
    expect(screen.getByText("Signs in as: mallory@else.test")).toBeInTheDocument();
    expect(screen.getByText("Careful: someone else here has the same name")).toBeInTheDocument();
    expect(screen.getByText(/mixes alphabets/)).toBeInTheDocument();
    cleanup();
    show({ tool: "remove_team_member", args: {}, targets: [{ id: "u", label: "Dana Lee", person: { email: "dana@corp.test", sameName: false, mixedAlphabets: false } }] });
    expect(screen.queryByText(/same name|mixes alphabets/)).toBeNull();
  });

  it("gives a project's key a line of its own, which its name can't imitate", () => {
    show({ targets: [{ id: "i", label: "Board", project: { name: "Launch (LAU)", key: "EVL" } }] });
    expect(screen.getByText("Project: Launch (LAU)")).toBeInTheDocument();
    expect(screen.getByText("Project key: EVL")).toBeInTheDocument();
    cleanup();
    show({ targets: [{ id: "p", label: "Launch", key: "LAU" }] });
    expect(screen.getByText("Project key: LAU")).toBeInTheDocument();
  });

  it("says the app's name is its own claim", () => {
    show();
    expect(screen.getByText(/the name this app gave itself/)).toBeInTheDocument();
  });

  it("starts the wait again when what it shows changes, so a second click can't approve it unread", () => {
    vi.useFakeTimers();
    try {
      const { rerender } = show();
      act(() => { vi.advanceTimersByTime(500); });
      const button = () => screen.getByRole("button", { name: "Approve" });
      expect(button()).toBeEnabled();
      // The same page drawn again is not a change.
      rerender(<ApprovalCard view={{ ...view }} />);
      expect(button()).toBeEnabled();
      rerender(<ApprovalCard view={{ ...view, seen: "i".repeat(64), targets: [{ id: "i", label: "ACME-4 Something else" }] }} />);
      expect(button()).toBeDisabled();
      fireEvent.click(button());
      expect(post).not.toHaveBeenCalled();
      act(() => { vi.advanceTimersByTime(499); });
      expect(button()).toBeDisabled();
      act(() => { vi.advanceTimersByTime(1); });
      expect(button()).toBeEnabled();
    } finally { vi.useRealTimers(); }
  });

  it("says where each thing is, and what a note says", () => {
    show({ tool: "share_note", args: { noteId: "i", visibility: "ORG" }, targets: [{ id: "i", label: "Plan", project: "none" }], facts: { visibility: "PRIVATE", excerpt: "We will lay off two people" } });
    expect(screen.getByText("Not in a project")).toBeInTheDocument();
    expect(screen.getByLabelText("What it says")).toHaveTextContent("lay off two people");
    expect(screen.getByText("Until now: only you")).toBeInTheDocument();
  });

  it("counts what changed and what didn't, now and when opened again", async () => {
    post.mockResolvedValue({ outcome: "done", changed: 3, skipped: 2 });
    show({ tool: "bulk_update_work_items", args: { priority: "LOW" }, targetCount: 5 });
    await approve();
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Partly done"));
    expect(screen.getByRole("status")).toHaveTextContent("3 items were changed and 2 left as they were");
    cleanup();
    show({ status: "DONE", result: { changed: 3, skipped: 2 } });
    expect(screen.getByRole("status")).toHaveTextContent("2 left as they were");
  });

  it("gives the reason when Cosmos refuses it", async () => {
    post.mockResolvedValue({ outcome: "failed", reason: "Only the author can change who sees this note" });
    show();
    await approve();
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Only the author"));
  });

  it("offers no buttons once answered", () => {
    show({ status: "DENIED" });
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent("You turned this down");
  });
});

it("has its own words for everything an app can ask for", () => {
  for (const t of MCP_TOOLS.filter((x) => x.approval)) expect(approvalWords(t.name, {}, 1).title, t.name).not.toContain("Allow");
});

it("says a project note is seen by the whole organization, which it is", () => {
  expect(approvalWords("share_note", { visibility: "PROJECT" }, 1).changes[0]).toContain("everyone in the organization");
});

// A planted argument the page never mentions is how someone approves what they didn't read.
it("mentions every argument a request can carry, or names it among what it changes", () => {
  /** Shown as the thing itself, in the list of targets, or only says where to look for it. */
  const SHOWN_AS_TARGETS = /^(itemId|ids|cql|linkId|commentId|objectiveId|milestoneId|boardId|viewId|meetingId|noteId|actionId|userId)$/;
  const SHOWN_BY: Record<string, string[]> = { projectId: ["add_project_member", "remove_project_member"], teamId: ["add_team_member", "remove_team_member"] };
  /** Only says where the target is; the target's own name is shown. */
  const WHERE_ONLY = ["unlink_items", "delete_milestone", "delete_board", "delete_ceremony_note", "delete_ceremony_action", "add_team_member", "remove_team_member"];
  for (const t of MCP_TOOLS.filter((x) => x.approval)) {
    const schema = toolDefinition(t.name)!.input_schema as { properties: Record<string, { enum?: string[]; type?: string }> };
    for (const [arg, spec] of Object.entries(schema.properties)) {
      if (SHOWN_AS_TARGETS.test(arg) || SHOWN_BY[arg]?.includes(t.name) || (/^(projectId|intervalId)$/.test(arg) && WHERE_ONLY.includes(t.name))) continue;
      const value = spec.type === "boolean" ? true : spec.type === "array" ? ["zz-value"] : "zz-value";
      const words = approvalWords(t.name, { [arg]: value }, 2, { [arg]: "zz-value" });
      const plain = approvalWords(t.name, {}, 2);
      expect(JSON.stringify(words), `${t.name}.${arg}`).not.toBe(JSON.stringify(plain));
    }
  }
});

it("calls a smaller role a loss, not an addition", () => {
  const w = approvalWords("add_project_member", { role: "VIEWER" }, 1, {}, { currentRole: "MANAGER" });
  expect(w).toMatchObject({ title: "Change this person's role on the project?", changes: ["Role: viewer (now manager)"], destructive: true });
  expect(w.detail).toContain("takes away");
  expect(approvalWords("add_project_member", { role: "LEAD" }, 1, {}, { currentRole: "MEMBER" }).destructive).toBe(false);
});

/** What the database deletes along with each thing, and the page's word for it. Null: not anyone's work. */
const GOES_TOO: Record<string, [tool: string, Record<string, string | null>]> = {
  WorkItem: ["delete_work_item", {
    Comment: "comments", Activity: "history", WorkItemLink: "links", KeyResultLink: "links", ObjectiveLink: "links",
    WorkItemAssignee: null, WorkItemWatcher: null, WorkItemLabel: null, CosmoRoutineDismissal: null,
  }],
  Comment: ["delete_comment", { CommentRevision: "versions", CommentReaction: "reactions", FeedbackAttachment: "attachments" }],
  Objective: ["delete_objective", { KeyResult: "key results", ObjectiveLink: "links", ObjectiveDependency: "other objectives" }],
  KeyResult: ["delete_objective", { KeyResultCheckin: "check-ins", KeyResultLink: "links" }],
  Milestone: ["delete_milestone", { MilestoneLink: "link to a phase and to work items", MilestonePhase: "link to a phase" }],
  Board: ["delete_board", { BoardColumn: "columns", DashboardWidget: "widgets", SprintCeremony: "ceremony", PersonalBoardLayout: null }],
  SprintCeremony: ["delete_board", { RetroNote: "notes", RetroActionItem: "actions" }],
  SavedView: ["delete_saved_view", { FilterSubscription: "subscriptions", SavedViewFavorite: null, SavedViewEditor: null }],
  SyncMeeting: ["delete_meeting", { MeetingAttendee: "updates" }],
  ProjectMember: ["remove_project_member", { TeamMember: "teams" }],
};
it("says what goes with each thing it deletes, as the schema has it", () => {
  const schema = readFileSync("prisma/schema.prisma", "utf8");
  for (const [model, [tool, words]] of Object.entries(GOES_TOO)) {
    const cascades = new Set<string>();
    for (const [, name, body] of schema.matchAll(/^model (\w+) \{([\s\S]*?)^\}/gm)) {
      if (new RegExp(`^\\s+\\w+\\s+${model}\\??\\s+@relation\\([^\\n]*fields:[^\\n]*onDelete: Cascade`, "m").test(body)) cascades.add(name);
    }
    expect([...cascades].sort(), model).toEqual(Object.keys(words).sort());
    const { title, detail } = approvalWords(tool, {}, 1);
    for (const word of Object.values(words)) if (word) expect(`${title} ${detail}`, `${model}: ${word}`).toContain(word);
  }
});

it("says who sees a private thing: a note, its author alone; a filter, its co-editors too", () => {
  expect(approvalWords("share_note", { visibility: "PRIVATE" }, 1).changes[0]).toContain("only you");
  const filter = approvalWords("share_saved_view", { visibility: "PRIVATE" }, 1, {}, { visibility: "ORG" }).changes.join();
  expect(filter).toContain("its owner and co-editors");
  expect(filter).not.toContain("only you");
});

it("names the new assignee, and their address apart from the name", () => {
  const { changes } = approvalWords("bulk_update_work_items", { assigneeId: "u" }, 2, { assigneeId: "Dana Lee" }, { assignee: { email: "mallory@else.test", sameName: true, mixedAlphabets: false } });
  expect(changes).toEqual(["Assigned to Dana Lee", "Signs in as: mallory@else.test", "Careful: someone else here has the same name"]);
});
