/**
 * How to connect each AI app, for this instance's address. PURE and
 * client-safe: Settings > Connected Apps and the developer guide both show
 * exactly this, so the two can't come to say different things.
 *
 * Add an app only with steps from its own documentation or from having done it.
 */
export interface SetupStep {
  text: string;
  code?: string;
}
export interface ClientSetup {
  key: string;
  label: string;
  steps: SetupStep[];
}

const APPROVE = "Your browser opens Cosmos. Sign in, choose what the app may do, and select Connect.";
const json = (value: unknown) => JSON.stringify(value, null, 2);

export function clientSetups(url: string): ClientSetup[] {
  return [
    {
      key: "claude-code",
      label: "Claude Code",
      steps: [
        {
          text: "Run these in a terminal. The first adds Cosmos to all your projects; the second signs you in.",
          code: `claude mcp add --transport http --scope user cosmos ${url}\nclaude mcp login cosmos`,
        },
        { text: APPROVE },
      ],
    },
    {
      key: "codex",
      label: "Codex",
      steps: [
        { text: "Run this in a terminal. It adds Cosmos and then signs you in.", code: `codex mcp add cosmos --url ${url}` },
        { text: APPROVE },
        { text: "To sign in again later:", code: "codex mcp login cosmos" },
      ],
    },
    {
      key: "cursor",
      label: "Cursor",
      steps: [
        {
          text: "Add this to ~/.cursor/mcp.json for all your projects, or to .cursor/mcp.json in one project. If the file already lists servers, add only the cosmos entry.",
          code: json({ mcpServers: { cosmos: { url } } }),
        },
        { text: `In Cursor's list of MCP servers, sign in to cosmos. ${APPROVE}` },
      ],
    },
    {
      key: "vs-code",
      label: "VS Code",
      steps: [
        {
          text: "From the Command Palette, run MCP: Open User Configuration and add this. If the file already lists servers, add only the cosmos entry.",
          code: json({ servers: { cosmos: { type: "http", url } } }),
        },
        { text: `Start the cosmos server. ${APPROVE}` },
      ],
    },
    {
      key: "gemini-cli",
      label: "Gemini CLI",
      steps: [
        { text: "Run this in a terminal:", code: `gemini mcp add --scope user --transport http cosmos ${url}` },
        { text: "Start Gemini, then sign in with:", code: "/mcp auth cosmos" },
        { text: APPROVE },
      ],
    },
    {
      key: "other",
      label: "Other app",
      steps: [
        { text: "An app can connect if it supports remote MCP servers over HTTP and signing in with OAuth. Give it this address:", code: url },
      ],
    },
  ];
}
