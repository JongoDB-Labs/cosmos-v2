import { describe, expect, it } from "vitest";
import "@/lib/ai/connectors";
import { isConfirmClass } from "@/lib/ai/confirm-class";
import { connectorToolNames } from "@/lib/ai/connectors";
import { cosmosTools } from "@/lib/ai/tools";
import { readingTools } from "@/lib/ai/tools/reading";
import { filterToolsByScope } from "./tool-filter";

/**
 * Every native read tool a READONLY channel bot is offered, by name. A bot's
 * answer is posted to everyone in the channel, and `filterToolsByScope` lets in
 * anything named get_/list_/…, so a tool added for somewhere else would reach
 * bots unnoticed. Adding a line here is a decision that its results may be
 * read out to a channel.
 */
const OFFERED = [
  "fetch_url", "generate_interval_brief", "get_board", "get_ceremony",
  "get_finance_summary", "get_person", "get_profit_and_loss", "get_trial_balance",
  "get_work_item", "list_blockers", "list_boards", "list_changes",
  "list_comments", "list_deliverables", "list_documents", "list_feedback",
  "list_goals", "list_intervals", "list_item_links", "list_kpis",
  "list_meetings", "list_milestones", "list_notes", "list_objectives",
  "list_org_members", "list_partners", "list_products", "list_project_members",
  "list_projects", "list_risks", "list_saved_views", "list_teams",
  "list_time_entries", "list_transitions", "list_work_items", "query_compliance_controls",
  "query_crm", "query_finance", "query_intervals", "query_work_items",
  "search_work_items", "semantic_search",
];

describe("what a channel bot can read", () => {
  const native = filterToolsByScope("READONLY", cosmosTools).filter((t) => !isConfirmClass(t) && !connectorToolNames().has(t.name));
  it("is exactly the reviewed list", () => {
    expect(native.map((t) => t.name).sort()).toEqual([...OFFERED].sort());
  });
  it("has no tool that opens one note, meeting or document", () => {
    const all = new Set(cosmosTools.map((t) => t.name));
    for (const t of readingTools) expect(all.has(t.name), t.name).toBe(false);
  });
});
