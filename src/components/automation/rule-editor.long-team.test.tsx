// @vitest-environment jsdom
// USMCPO-96: "Set field: Team" in the rule editor. The value shows the team's
// name (not its id) cut with a tooltip; a team that is gone reads "Unknown
// team", but only once the teams have loaded (a valid team must never read
// "Unknown team" while they load).
import { describe, it, expect, afterEach, beforeAll, vi } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";

import { RuleEditor, type RuleChoices, type RuleDraft } from "./rule-editor";

beforeAll(() => {
  if (!("ResizeObserver" in globalThis)) {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
  }
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};
  for (const m of ["hasPointerCapture", "setPointerCapture", "releasePointerCapture"] as const) {
    // @ts-expect-error no-op pointer-capture stubs for jsdom
    if (!Element.prototype[m]) Element.prototype[m] = () => {};
  }
});
afterEach(cleanup);

const LONG = "W".repeat(80);
const LONG_ID = "dddddddd-0000-4000-8000-00000000000d";
const CHOICES: RuleChoices = {
  statuses: [{ key: "done", name: "Done", category: "DONE" }],
  members: [],
  teams: [{ id: "aaaaaaaa-0000-4000-8000-00000000000a", name: "Alpha" }, { id: LONG_ID, name: LONG }],
  intervals: [],
  webhooks: null,
};
const draft = (value: string | null): RuleDraft => ({
  name: "Route to team",
  spec: {
    trigger: { on: "item.transitioned", toCategory: ["DONE"] },
    scope: "trigger",
    actions: [{ kind: "setField", field: "teamId", value }],
    options: { includeImports: false },
  } as RuleDraft["spec"],
  allowChain: false,
});

function renderEditor(value: string | null, choices: RuleChoices = CHOICES) {
  render(<RuleEditor open onOpenChange={vi.fn()} initial={draft(value)} title="Edit rule" choices={choices} saving={false} serverIssues={[]} onSave={vi.fn()} />);
  return screen.getByRole("combobox", { name: "Action 1 value" });
}

describe("RuleEditor set-field Team — long names (USMCPO-96)", () => {
  it("shows the team name (not the id) with the full name in its tooltip", () => {
    const value = renderEditor(LONG_ID);
    expect(value).toHaveTextContent(LONG);
    expect(value).not.toHaveTextContent(LONG_ID);
    expect(value.querySelector("span[title]")).toHaveAttribute("title", LONG);
  });

  it("a team that is gone reads Unknown team once teams have loaded", () => {
    const value = renderEditor("eeeeeeee-0000-4000-8000-00000000000e");
    expect(value).toHaveTextContent("Unknown team");
  });

  it("while teams load, a saved team reads Loading…, not Unknown team", () => {
    const value = renderEditor(LONG_ID, { ...CHOICES, teams: [], teamsStatus: "pending" });
    expect(value).toHaveTextContent("Loading…");
    expect(value).not.toHaveTextContent("Unknown team");
  });

  it("after a failed load, a saved team reads Couldn't load teams", () => {
    const value = renderEditor(LONG_ID, { ...CHOICES, teams: [], teamsStatus: "error" });
    expect(value).toHaveTextContent("Couldn't load teams");
  });

  it("the rule's list, action and setField row can shrink", () => {
    const value = renderEditor(LONG_ID);
    const li = value.closest("li")!;
    const cls = (el: Element | null) => (el?.getAttribute("class") ?? "").split(/\s+/);
    expect(cls(li)).toContain("min-w-0");
    expect(cls(li.parentElement)).toContain("min-w-0");
    expect(cls(value.parentElement)).toContain("min-w-0");
  });
});
