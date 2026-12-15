import { describe, it, expect } from "vitest";
import { toolCallToArtifact, artifactsFromToolCalls, toolCallToDraftArtifact, draftArtifactsFromToolCalls } from "./artifacts";

const ORG = { orgSlug: "acme" };

describe("toolCallToArtifact — mutating tool results become linked cards", () => {
  it("create_work_item → linked card deep-linking by id (no project key needed)", () => {
    const a = toolCallToArtifact(
      {
        id: "tc1",
        name: "create_work_item",
        arguments: { projectId: "p-uuid", title: "Fix login" },
        result: { created: true, id: "wi-123", ticketNumber: 42, title: "Fix login bug" },
      },
      ORG,
    );
    expect(a).toMatchObject({
      toolCallId: "tc1",
      entityType: "workItem",
      action: "created",
      id: "wi-123",
      typeLabel: "Work item",
      url: "/acme/work-items?item=wi-123",
    });
    // ticket + title compose the label.
    expect(a?.label).toBe("#42 Fix login bug");
  });

  it("create_project → link uses the project KEY from the args", () => {
    const a = toolCallToArtifact(
      {
        id: "tc2",
        name: "create_project",
        arguments: { name: "Apollo", key: "APOLLO" },
        // executor nests `project` but selects only id/archived/timestamps (no key).
        result: { created: true, id: "proj-1", project: { id: "proj-1", archived: false } },
      },
      ORG,
    );
    expect(a).toMatchObject({
      entityType: "project",
      action: "created",
      label: "Apollo",
      url: "/acme/projects/APOLLO",
    });
  });

  it("create_note → linked via the ?note= focus param (id only)", () => {
    const a = toolCallToArtifact(
      { id: "tc3", name: "create_note", result: { created: true, id: "n-9", title: "Kickoff notes" } },
      ORG,
    );
    expect(a?.url).toBe("/acme/notes?note=n-9");
    expect(a?.label).toBe("Kickoff notes");
  });

  it("delete_work_item → card present but NOT linked (entity is gone)", () => {
    const a = toolCallToArtifact(
      {
        id: "tc4",
        name: "delete_work_item",
        arguments: { itemId: "wi-5" },
        result: { deleted: true, id: "wi-5", ticketNumber: 5, title: "Old task" },
      },
      ORG,
    );
    expect(a?.action).toBe("deleted");
    expect(a?.url).toBeNull();
    expect(a?.label).toBe("#5 Old task");
  });

  it("create_objective → card present, un-linked (project-scoped URL needs a key it doesn't have)", () => {
    const a = toolCallToArtifact(
      {
        id: "tc5",
        name: "create_objective",
        arguments: { projectId: "p-uuid", title: "Grow ARR" },
        result: { created: true, id: "obj-1", objective: { id: "obj-1", projectId: "p-uuid" } },
      },
      ORG,
    );
    expect(a).toMatchObject({ entityType: "objective", action: "created", label: "Grow ARR" });
    expect(a?.url).toBeNull(); // no project key available → graceful non-link
  });

  it("update_work_item → uses the id the user passed when the result omits it", () => {
    const a = toolCallToArtifact(
      {
        id: "tc6",
        name: "update_work_item",
        arguments: { id: "wi-77", status: "IN_PROGRESS" },
        result: { updated: true, id: "wi-77", ticketNumber: 77, title: "Ship it" },
      },
      ORG,
    );
    expect(a).toMatchObject({ action: "updated", id: "wi-77", url: "/acme/work-items?item=wi-77" });
  });

  // A confirm-class call without its token changes nothing: the loop answers
  // with a preview. A card there said "deleted" for a board that still existed.
  it("returns null for a confirmation preview, and cards the confirmed call (positive control)", () => {
    const args = { projectId: "p-1", boardId: "b-1" };
    const preview = {
      status: "confirmation_required",
      tool: "delete_board",
      change: args,
      targetCount: 2,
      targetIds: ["b-1", "p-1"],
      expiresAt: "2026-01-01T00:05:00.000Z",
      instruction: "Nothing has changed yet.",
    };
    expect(toolCallToArtifact({ id: "tc-p", name: "delete_board", arguments: args, result: preview }, ORG)).toBeNull();
    expect(toolCallToArtifact({ id: "tc-u", name: "update_work_item", arguments: { itemId: "wi-1" }, result: { ...preview, tool: "update_work_item" } }, ORG)).toBeNull();

    const done = toolCallToArtifact(
      { id: "tc-c", name: "delete_board", arguments: { ...args, confirmationToken: "cf1.k.n.m" }, result: { deleted: true, id: "b-1", board: { id: "b-1", name: "Standup", projectId: "p-1" } } },
      ORG,
    );
    expect(done?.action).toBe("deleted");
    expect(done?.id).toBe("b-1");
    expect(done?.label).toBe("Standup");
  });

  it("returns null for a FAILED mutation (error result, no id)", () => {
    expect(
      toolCallToArtifact(
        { id: "tc7", name: "create_work_item", result: { error: "Project not found" } },
        ORG,
      ),
    ).toBeNull();
  });

  it("returns null for a READ tool (list_projects) — no card for queries", () => {
    expect(
      toolCallToArtifact(
        { id: "tc8", name: "list_projects", result: { count: 3, projects: [] } },
        ORG,
      ),
    ).toBeNull();
  });

  it("returns null for an unmapped mutating tool (create_interval)", () => {
    expect(
      toolCallToArtifact(
        { id: "tc9", name: "create_interval", result: { created: true, id: "cy-1" } },
        ORG,
      ),
    ).toBeNull();
  });

  it("falls back to a short-id label when no title/name is available", () => {
    const a = toolCallToArtifact(
      { id: "tc10", name: "update_kpi", arguments: { id: "kpi-abcdef123" }, result: { updated: true, id: "kpi-abcdef123" } },
      ORG,
    );
    expect(a?.label).toBe("KPI kpi-abcd");
  });
});

describe("artifactsFromToolCalls", () => {
  it("keeps only the artifact-producing calls, in order", () => {
    const arts = artifactsFromToolCalls(
      [
        { id: "a", name: "list_work_items", result: { count: 1, items: [] } },
        { id: "b", name: "create_work_item", result: { created: true, id: "wi-1", ticketNumber: 1, title: "One" } },
        { id: "c", name: "create_note", result: { created: true, id: "n-1", title: "Two" } },
      ],
      ORG,
    );
    expect(arts.map((a) => a.id)).toEqual(["wi-1", "n-1"]);
  });

  it("is empty for undefined / empty input", () => {
    expect(artifactsFromToolCalls(undefined, ORG)).toEqual([]);
    expect(artifactsFromToolCalls([], ORG)).toEqual([]);
  });
});

// A whiteboard Cosmo creates must be reachable in one click, exactly as a work
// item is. The board is a PLUGIN surface, so it is linked through
// PLUGIN_ARTIFACT rather than by adding a member to the mentions registry.
describe("plugin artifacts — a whiteboard Cosmo created", () => {
  const call = {
    id: "tc-wb",
    name: "create_whiteboard",
    arguments: { title: "Cloud service models", layers: [{ label: "SaaS", nodes: ["CRM"] }] },
    result: {
      id: "wb-abc",
      title: "Cloud service models",
      visibility: "PRIVATE",
      projectId: null,
      elementCount: 15,
      truncated: false,
      note: "Created PRIVATE — only you can open it until you share it.",
    },
  };

  it("becomes a card that deep-links to the board", () => {
    expect(toolCallToArtifact(call, ORG)).toMatchObject({
      toolCallId: "tc-wb",
      entityType: "whiteboard",
      action: "created",
      id: "wb-abc",
      label: "Cloud service models",
      typeLabel: "Whiteboard",
      url: "/acme/whiteboard/wb-abc",
    });
  });

  it("carries its own badge glyph, since it is not in ENTITY_PREFIX", () => {
    expect(toolCallToArtifact(call, ORG)?.glyph).toBeTruthy();
  });

  it("produces no card when the board was not created", () => {
    const failed = { ...call, result: { error: "Whiteboard not found" } };
    expect(toolCallToArtifact(failed, ORG)).toBeNull();
  });

  it("does NOT card add_to_whiteboard, which edits a board the user already had", () => {
    // Deliberate: the artifact verbs are create/update/delete, and `add_` is
    // none of them. Pinned so the omission reads as a decision, not an
    // oversight, if someone later wonders why appends are silent.
    expect(
      toolCallToArtifact(
        { id: "tc-add", name: "add_to_whiteboard", arguments: { boardId: "wb-abc" }, result: { id: "wb-abc", added: 4 } },
        ORG,
      ),
    ).toBeNull();
  });

  it("still carries a glyph for a CORE entity", () => {
    // Regression guard: the glyph moved onto the artifact, so the core path
    // must resolve it too or every existing card loses its badge.
    const a = toolCallToArtifact(
      { id: "t", name: "create_note", arguments: { title: "N" }, result: { id: "n-1", title: "N" } },
      ORG,
    );
    expect(a?.glyph).toBeTruthy();
    expect(a?.entityType).toBe("note");
  });
});

describe("toolCallToDraftArtifact — a draft plan's card", () => {
  const BATCH = "0b9e8a3c-1d2f-4a5b-8c7d-6e5f4a3b2c1d";
  const good = {
    batchId: BATCH, revision: 1, rowCount: 47, problemCount: 2,
    card: { projectKey: "PLAT", groups: [{ type: "Epic", titles: ["Login"] }, { type: "Story", titles: ["Form", "API"] }] },
  };
  const tc = (result: unknown, name = "draft_work_item_batch") => ({ id: "tc9", name, arguments: {}, result });

  it("a good stored result: the Review plan link and the titles", () => {
    expect(toolCallToDraftArtifact(tc(good), ORG)).toEqual({
      toolCallId: "tc9", batchId: BATCH, url: `/acme/projects/PLAT/plan-items/${BATCH}`, projectKey: "PLAT", rowCount: 47,
      groups: good.card.groups,
    });
  });

  it.each([
    ["a result with error", { error: "Project not found" }],
    ["a non-UUID batchId", { ...good, batchId: "../../admin" }],
    ["a project key with other characters", { ...good, card: { ...good.card, projectKey: "PL/AT" } }],
    ["a missing card", { ...good, card: undefined }],
  ])("no card for %s", (_, result) => {
    expect(toolCallToDraftArtifact(tc(result), ORG)).toBeNull();
    expect(toolCallToArtifact(tc(result), ORG)).toBeNull();
  });

  it("a malformed groups list: the link, with no titles", () => {
    const a = toolCallToDraftArtifact(tc({ ...good, card: { projectKey: "PLAT", groups: [{ type: 1, titles: "x" }] } }), ORG);
    expect(a?.url).toBe(`/acme/projects/PLAT/plan-items/${BATCH}`);
    expect(a?.groups).toEqual([]);
  });

  it("toolCallToArtifact returns null for the draft tool, and another tool's result is no draft card", () => {
    expect(toolCallToArtifact(tc(good), ORG)).toBeNull();
    expect(toolCallToDraftArtifact(tc(good, "create_work_item"), ORG)).toBeNull();
  });

  it("three chunk calls into one draft: one card, from the last call", () => {
    const cards = draftArtifactsFromToolCalls(
      [
        { id: "a", name: "draft_work_item_batch", result: { ...good, rowCount: 40 } },
        { id: "b", name: "draft_work_item_batch", result: { error: "The draft changed on its page." } },
        { id: "c", name: "draft_work_item_batch", result: { ...good, rowCount: 80 } },
      ],
      ORG,
    );
    expect(cards.map((c) => [c.toolCallId, c.rowCount])).toEqual([["c", 80]]);
  });
});
