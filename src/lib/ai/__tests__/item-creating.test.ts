import { describe, it, expect } from "vitest";
import { cosmosTools } from "../tools";
import { ITEM_CREATING_TOOLS, ITEM_CREATE_CAP, capRefusal, isItemCreating, usesSlot } from "../item-creating";
import { internalFailureRefusal, badIdRefusal } from "../egress/refusal";

describe("item-creating tools", () => {
  it("the tagged core tools are exactly ITEM_CREATING_TOOLS", () => {
    expect(cosmosTools.filter(isItemCreating).map((t) => t.name).sort()).toEqual([...ITEM_CREATING_TOOLS].sort());
  });

  it("the cap is 3", () => {
    expect(ITEM_CREATE_CAP).toBe(3);
  });

  it("refusal texts", () => {
    expect(capRefusal("create_work_item")).toEqual({
      error:
        "Limit reached: at most 3 items can be created one at a time in one reply. Nothing was created. If draft_work_item_batch is in your tools, put the remaining items in one draft for the user to review. Otherwise list them for the user to create.",
    });
    expect(capRefusal("promote_ceremony_action")).toEqual({
      error: "Limit reached: at most 3 items can be created one at a time in one reply. Nothing was promoted. Tell the user which action items are still to promote.",
    });
    expect(capRefusal("some_future_tool")).toEqual({
      error: "Limit reached: at most 3 items can be created one at a time in one reply. Nothing was done.",
    });
  });
});

describe("usesSlot", () => {
  it("a created item uses a slot", () => {
    expect(usesSlot("create_work_item", { created: true, workItem: {} })).toBe(true);
    expect(usesSlot("create_work_item", { workItem: {} })).toBe(true);
  });
  it("an already-promoted action (created: false) does not", () => {
    expect(usesSlot("promote_ceremony_action", { created: false, workItem: {} })).toBe(false);
  });
  it("a refusal does not", () => {
    expect(usesSlot("create_work_item", { error: "Insufficient permissions" })).toBe(false);
    expect(usesSlot("create_work_item", { error: badIdRefusal("create_work_item") })).toBe(false);
  });
  it("an internal failure (the executor threw) does", () => {
    expect(usesSlot("create_work_item", { error: internalFailureRefusal("create_work_item") })).toBe(true);
    expect(usesSlot("promote_ceremony_action", { error: internalFailureRefusal("promote_ceremony_action") })).toBe(true);
  });
  it("another tool's internal-failure text is a plain refusal", () => {
    expect(usesSlot("create_work_item", { error: internalFailureRefusal("list_projects") })).toBe(false);
  });
});
