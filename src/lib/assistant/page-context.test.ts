// What the assistant panel sends about the page: the page label, the board
// filters as ids, and the store that holds what is open. Pure; no DOM.
import { describe, it, expect, beforeEach } from "vitest";
import { pageKindFor } from "./page-kind";
import { filterIdsFromClassic, filterIdsFromCql } from "./filter-ids";
import { contextForSend, usePageContextStore } from "./page-context-store";
import type { CqlQuery } from "@/lib/query/ast";

const U1 = "11111111-1111-4111-8111-111111111111";
const U2 = "22222222-2222-4222-8222-222222222222";
const T1 = "33333333-3333-4333-8333-333333333333";
const T2 = "44444444-4444-4444-8444-444444444444";
const L1 = "55555555-5555-4555-8555-555555555555";

describe("pageKindFor", () => {
  it.each([
    ["/acme", "home"],
    ["/acme/projects", "projects"],
    ["/acme/projects/FAL", "project"],
    ["/acme/projects/FAL/boards/kanban", "board"],
    ["/acme/projects/FAL/settings/general", "project-settings"],
    ["/acme/projects/FAL/intervals", "sprints"],
    ["/acme/projects/FAL/goals", "project"],
    ["/acme/work-items", "work-items"],
    ["/acme/settings/preferences", "settings"],
    ["/acme/crm/contacts", "other"],
  ])("%s → %s", (path, kind) => {
    expect(pageKindFor(path)).toBe(kind);
  });
});

const classic = { assigneeId: null, columnKeys: [], types: [], labels: [] };

describe("filterIdsFromClassic", () => {
  const types = [
    { id: T1, key: "software.task" },
    { id: T2, key: "consulting.task" },
    { id: "x", key: "software.bug" },
  ];
  it("maps a bare type key to every type id with that key, labels by name, status keys as is", () => {
    expect(filterIdsFromClassic({ ...classic, assigneeId: U1, types: ["TASK"], labels: ["security"], columnKeys: ["done"] }, types, [{ id: L1, name: "security" }])).toEqual({
      assigneeIds: [U1],
      statusKeys: ["done"],
      typeIds: [T1, T2],
      labelIds: [L1],
    });
  });
  it("never carries the search text; flags it as another filter instead", () => {
    const out = filterIdsFromClassic({ ...classic, columnKeys: ["done"], search: "secret words" }, types, []);
    expect(JSON.stringify(out)).not.toContain("secret");
    expect(out).toEqual({ statusKeys: ["done"], others: true });
  });
  it("a value it can't map to an id is left out and flagged", () => {
    expect(filterIdsFromClassic({ ...classic, columnKeys: ["done"], labels: ["unknown"], assigneeId: "me" }, types, [])).toEqual({
      statusKeys: ["done"],
      others: true,
    });
  });
  it("only filters that are not sent as values → the others flag alone; no filter → null", () => {
    expect(filterIdsFromClassic({ ...classic, priorities: ["HIGH"] }, types, [])).toEqual({ others: true });
    expect(filterIdsFromClassic({ ...classic, search: "secret" }, types, [])).toEqual({ others: true });
    expect(filterIdsFromClassic(classic, types, [])).toBeNull();
  });
});

const ref = (entity: string, id: string) => ({ t: "ref", entity, id, label: "Name" });
const sys = (id: string) => ({ kind: "sys", id });
const q = (where: unknown) => ({ v: 1, where }) as unknown as CqlQuery;

describe("filterIdsFromCql (the resolved query)", () => {
  it("reads positive AND-ed ref clauses and only their ids", () => {
    const out = filterIdsFromCql(
      q({
        op: "and",
        args: [
          { op: "cmp", field: sys("assignee"), cmp: "eq", value: ref("user", U1) },
          { op: "in", field: sys("status"), values: [ref("status", "todo"), ref("status", "in-progress")] },
          { op: "cmp", field: sys("type"), cmp: "eq", value: ref("type", T1) },
          { op: "in", field: sys("label"), values: [ref("label", L1)] },
        ],
      }),
    );
    expect(out).toEqual({ assigneeIds: [U1], statusKeys: ["todo", "in-progress"], typeIds: [T1], labelIds: [L1] });
    expect(JSON.stringify(out)).not.toContain("Name");
  });
  it("leaves out OR, NOT, negation, text and functions, and flags them", () => {
    const out = filterIdsFromCql(
      q({
        op: "and",
        args: [
          { op: "cmp", field: sys("assignee"), cmp: "eq", value: ref("user", U1) },
          { op: "in", field: sys("status"), negate: true, values: [ref("status", "done")] },
          { op: "text", field: sys("summary"), query: "radar secret" },
          { op: "cmp", field: sys("assignee"), cmp: "eq", value: { t: "fn", name: "currentUser", args: [] } },
          { op: "or", args: [{ op: "cmp", field: sys("type"), cmp: "eq", value: ref("type", T1) }] },
        ],
      }),
    );
    // `me` is a function, not read; only U1's id is sent, with the rest flagged.
    expect(out).toEqual({ assigneeIds: [U1], others: true });
    const two = filterIdsFromCql(
      q({ op: "and", args: [{ op: "cmp", field: sys("assignee"), cmp: "eq", value: ref("user", U2) }, { op: "text", field: sys("summary"), query: "radar" }] }),
    );
    expect(two).toEqual({ assigneeIds: [U2], others: true });
    expect(JSON.stringify(two)).not.toContain("radar");
  });
  it("a field constrained twice by ids is ambiguous and dropped", () => {
    const twice = q({ op: "and", args: [
      { op: "cmp", field: sys("assignee"), cmp: "eq", value: ref("user", U1) },
      { op: "cmp", field: sys("assignee"), cmp: "eq", value: ref("user", U2) },
      { op: "cmp", field: sys("type"), cmp: "eq", value: ref("type", T1) },
    ] });
    expect(filterIdsFromCql(twice)).toEqual({ typeIds: [T1], others: true });
  });
  it("an OR at the top sends no values, only the others flag; no query → null", () => {
    expect(filterIdsFromCql(q({ op: "or", args: [{ op: "cmp", field: sys("assignee"), cmp: "eq", value: ref("user", U1) }] }))).toEqual({ others: true });
    expect(filterIdsFromCql(null)).toBeNull();
  });
  it("every kind over the cap → the others flag alone", () => {
    const many = Array.from({ length: 21 }, (_, i) => ref("status", `s${i}`));
    expect(filterIdsFromCql(q({ op: "in", field: sys("status"), values: many }))).toEqual({ others: true });
  });
});

describe("page context store", () => {
  const S = usePageContextStore;
  beforeEach(() => {
    S.setState({ project: undefined, board: undefined, workItem: undefined, filters: undefined, owners: {}, off: false, muted: {}, last: null });
  });

  it("keeps the last-opened item after its sheet closes, and drops it on navigation for good", () => {
    S.getState().set("workItem", { id: U1, label: "#1", pathname: "/a/projects/F/boards/k" });
    expect(contextForSend(S.getState(), "/a/projects/F/boards/k")?.workItemId).toBe(U1);
    S.getState().clearIfNavigated("/a/projects/F/boards/other");
    S.getState().clearIfNavigated("/a/projects/F/boards/k");
    expect(contextForSend(S.getState(), "/a/projects/F/boards/k")?.workItemId).toBeUndefined();
  });

  it("ignores an item recorded on another page even before the drawer clears it", () => {
    S.getState().set("workItem", { id: U1, label: "#1", pathname: "/a/x" });
    expect(contextForSend(S.getState(), "/a/y")?.workItemId).toBeUndefined();
  });

  it("a stale writer's clear does not remove a newer value", () => {
    const old = S.getState().set("project", { id: U1, label: "Old" });
    S.getState().set("project", { id: U2, label: "New" });
    S.getState().clear("project", old);
    expect(S.getState().project?.id).toBe(U2);
  });

  it("sends filters only with a board", () => {
    S.getState().set("filters", { ids: { statusKeys: ["done"] }, count: 1, pathname: "/a/w" });
    expect(contextForSend(S.getState(), "/a/w")?.filters).toBeUndefined();
    S.getState().set("board", { id: U2, label: "Kanban" });
    expect(contextForSend(S.getState(), "/a/w")?.filters).toEqual({ statusKeys: ["done"] });
  });

  it("sends the others flag alone with a board (filters not sent as values)", () => {
    S.getState().set("board", { id: U2, label: "Kanban" });
    S.getState().set("filters", { ids: { others: true }, count: 0, pathname: "/a/w" });
    expect(contextForSend(S.getState(), "/a/w")?.filters).toEqual({ others: true });
  });

  it("a × on one board's filters does not hide another board's", () => {
    S.getState().set("board", { id: U2, label: "A" });
    S.getState().set("filters", { ids: { others: true }, count: 0, pathname: "/a/boards/a" });
    S.getState().mute("filters");
    expect(contextForSend(S.getState(), "/a/boards/a")?.filters).toBeUndefined();
    S.getState().set("board", { id: U1, label: "B" });
    S.getState().set("filters", { ids: { others: true }, count: 0, pathname: "/a/boards/b" });
    expect(contextForSend(S.getState(), "/a/boards/b")?.filters).toEqual({ others: true });
  });

  it("off and mutes live in the store (survive a panel remount); a mute is for that value only", () => {
    S.getState().set("project", { id: U1, label: "P" });
    S.getState().mute("project");
    expect(contextForSend(S.getState(), "/a")?.projectId).toBeUndefined();
    S.getState().set("project", { id: U2, label: "Q" });
    expect(contextForSend(S.getState(), "/a")?.projectId).toBe(U2);
    S.getState().setOff(true);
    expect(contextForSend(usePageContextStore.getState(), "/a")).toBeUndefined();
  });
});
