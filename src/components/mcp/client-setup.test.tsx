import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { clientSetups } from "@/lib/mcp/client-setup";
import { McpClientSetup } from "./client-setup";

const URL = "https://cosmos.acme.test/api/mcp";
const codes = (key: string) => clientSetups(URL).find((c) => c.key === key)!.steps.flatMap((s) => s.code ?? []).join("\n");

describe("connecting each app", () => {
  it("names this Cosmos for every app, and no other", () => {
    for (const c of clientSetups(URL)) expect(codes(c.key), c.key).toContain(URL);
  });

  it("adds Cosmos for all of a person's projects, and signs them in", () => {
    expect(codes("claude-code")).toBe(`claude mcp add --transport http --scope user cosmos ${URL}\nclaude mcp login cosmos`);
    expect(codes("codex")).toContain(`codex mcp add cosmos --url ${URL}`);
    expect(codes("gemini-cli")).toContain("--scope user --transport http");
    expect(JSON.parse(codes("cursor"))).toEqual({ mcpServers: { cosmos: { url: URL } } });
    expect(JSON.parse(codes("vs-code"))).toEqual({ servers: { cosmos: { type: "http", url: URL } } });
  });

  it("shows one app at a time, by click or arrow key", () => {
    render(<McpClientSetup url={URL} />);
    expect(screen.getByRole("tabpanel", { name: "Claude Code" })).toHaveTextContent("claude mcp login cosmos");
    fireEvent.click(screen.getByRole("tab", { name: "Codex" }));
    expect(screen.getByRole("tabpanel", { name: "Codex" })).toHaveTextContent("codex mcp add");
    expect(screen.queryByText(/claude mcp add/)).toBeNull();
    fireEvent.keyDown(screen.getByRole("tab", { name: "Codex" }), { key: "ArrowRight" });
    expect(screen.getByRole("tab", { name: "Cursor" })).toHaveFocus();
    fireEvent.keyDown(screen.getByRole("tab", { name: "Cursor" }), { key: "End" });
    expect(screen.getByRole("tabpanel", { name: "Other app" })).toHaveTextContent(URL);
  });
});
