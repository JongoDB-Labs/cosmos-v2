// USMCPO-84: the assistant's tool descriptions say how archived items are
// handled, so it can explain two different totals and knows how to find an
// archived item. A guard against the text, or the opt-in property, being dropped.
import { describe, expect, it } from "vitest";
import { cosmosTools, type ToolDefinition } from "../tools";
import { projectTools } from "./projects";
import { workItemTools } from "./work-items";
import { ceremonyTools } from "./ceremonies";

const all: ToolDefinition[] = [...cosmosTools, ...projectTools, ...workItemTools, ...ceremonyTools];
const tool = (name: string) => {
  const t = all.find((d) => d.name === name);
  if (!t) throw new Error(`no tool ${name}`);
  return t;
};

describe("tool descriptions and archived items", () => {
  it.each([
    ["complete_interval", /archived items are not counted and stay in the interval/i],
    ["list_intervals", /item counts leave out archived items/i],
    ["query_intervals", /item counts leave out archived items/i],
    ["update_interval", /only complete_interval records a new one/i],
    ["generate_interval_brief", /include items archived after it was completed/i],
    ["get_ceremony", /include items archived after it was completed/i],
    ["archive_work_item", /includeArchived/],
  ])("%s", (name, text) => {
    expect(tool(name).description).toMatch(text);
  });

  it.each(["list_work_items", "query_work_items"])("%s leaves archived items out unless asked", (name) => {
    const t = tool(name);
    expect(t.description).toMatch(/archived items are left out unless includeArchived is true/i);
    const props = (t.input_schema as { properties: Record<string, { type?: string }> }).properties;
    expect(props.includeArchived?.type).toBe("boolean");
  });
});
