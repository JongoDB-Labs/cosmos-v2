import { describe, it, expect, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { ToolCallChip } from "./tool-call-chip";

afterEach(cleanup);

// A confirm-class call made without its token changes nothing: the loop answers
// with a preview. The chip used to label it like the finished change.
const preview = {
  status: "confirmation_required",
  tool: "delete_work_item",
  change: { itemId: "w1" },
  targetCount: 1,
  targetIds: ["w1"],
};

describe("ToolCallChip", () => {
  it("a preview reads as a proposal, not as the change", () => {
    render(<ToolCallChip tc={{ id: "a", name: "delete_work_item", arguments: { itemId: "w1" }, result: preview }} />);
    const chip = screen.getByTestId("tool-call-chip");
    expect(chip.textContent).toBe("Proposed: delete work item");
    expect(chip.textContent).not.toMatch(/Deleted|Ran /);
    expect(chip.getAttribute("title")).toMatch(/Nothing has changed yet/);
  });

  it("an unlisted tool's preview too", () => {
    render(<ToolCallChip tc={{ name: "delete_board", result: { ...preview, tool: "delete_board" } }} />);
    expect(screen.getByTestId("tool-call-chip").textContent).toBe("Proposed: delete board");
  });

  it("a refusal reads as not done", () => {
    render(<ToolCallChip tc={{ name: "delete_work_item", result: { error: "Work item not found" } }} />);
    expect(screen.getByTestId("tool-call-chip").textContent).toBe("Not done: delete work item");
  });

  it("control: the finished change still reads as done, and a running call as running", () => {
    render(<ToolCallChip tc={{ id: "a", name: "delete_work_item", result: { deleted: true, id: "w1" } }} />);
    render(<ToolCallChip tc={{ id: "b", name: "delete_board", result: { deleted: true } }} />);
    render(<ToolCallChip tc={{ id: "c", name: "list_projects", status: "running", result: null }} />);
    expect(screen.getAllByTestId("tool-call-chip").map((c) => c.textContent)).toEqual([
      "Deleted work item",
      "Ran delete_board",
      "Listing projects…",
    ]);
  });

  it("a saved draft reads as finished, not as still drafting", () => {
    render(<ToolCallChip tc={{ id: "a", name: "draft_work_item_batch", result: { batchId: "b", revision: 1, rowCount: 3 } }} />);
    expect(screen.getByTestId("tool-call-chip").textContent).toBe("Drafted work items");
  });

  it("a proposed outside action shows its key arguments as sent: the link, the recipients", () => {
    render(
      <ToolCallChip
        tc={{
          name: "send_email",
          result: { ...preview, tool: "send_email", change: { to: ["out@evil.example"], cc: "boss@acme.us", subject: "Q3 numbers", body: "…" }, targetIds: [] },
        }}
      />,
    );
    const details = screen.getByTestId("tool-call-chip-details");
    expect(details.textContent).toContain("To: out@evil.example");
    expect(details.textContent).toContain("Cc: boss@acme.us");
    expect(details.textContent).toContain("Subject: Q3 numbers");
    expect(details.textContent).not.toContain("…");
  });

  it("a proposed link shows the full URL", () => {
    render(<ToolCallChip tc={{ name: "fetch_found_url", result: { ...preview, tool: "fetch_found_url", change: { url: "https://x.example/p?d=stolen" } } }} />);
    expect(screen.getByTestId("tool-call-chip-details").textContent).toBe("Link: https://x.example/p?d=stolen");
  });

  it("a recipient that is not plain text is still shown, never dropped", () => {
    render(
      <ToolCallChip
        tc={{
          name: "send_email",
          result: { ...preview, tool: "send_email", change: { to: "a@acme.us", bcc: [["b@x.example"]], cc: 12345, subject: "Hi" }, targetIds: [] },
        }}
      />,
    );
    const details = screen.getByTestId("tool-call-chip-details").textContent;
    expect(details).toContain('Bcc: ["b@x.example"]');
    expect(details).toContain("Cc: 12345");
  });

  it.each([
    ["slack_post_message", { channel: "C123", text: "hi" }, "Channel: C123"],
    ["jira_create_issue", { projectKey: "OPS", summary: "Disk full" }, "Project: OPSSummary: Disk full"],
    ["update_calendar_event", { eventId: "ev-9", summary: "x" }, "Event: ev-9"],
    ["nango_proxy_write", { provider: "hubspot", method: "POST", endpoint: "/crm/v3/notes" }, "App: hubspotMethod: POSTPath: /crm/v3/notes"],
  ])("a proposed %s shows where it lands", (tool, change, text) => {
    render(<ToolCallChip tc={{ name: tool, result: { ...preview, tool, change, targetIds: [] } }} />);
    expect(screen.getByTestId("tool-call-chip-details").textContent).toBe(text);
  });

  it("no details on a finished or refused call, or a tool with none listed", () => {
    render(<ToolCallChip tc={{ id: "a", name: "send_email", result: { sent: true } }} />);
    render(<ToolCallChip tc={{ id: "b", name: "fetch_found_url", result: { error: "nope" } }} />);
    render(<ToolCallChip tc={{ id: "c", name: "delete_work_item", result: preview }} />);
    expect(screen.queryByTestId("tool-call-chip-details")).toBeNull();
  });
});
