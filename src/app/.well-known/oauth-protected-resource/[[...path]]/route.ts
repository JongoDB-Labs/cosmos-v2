import { NextResponse } from "next/server";
import { getPublicOrigin } from "@/lib/auth/public-url";
import { mcpResource } from "@/lib/auth/oauth/http";
import { DEFAULT_SCOPES } from "@/lib/auth/oauth/scopes";

const PATHS = new Set(["", "api/mcp", "api/mcp/readonly"]);

/** RFC 9728: which server to ask for access to the MCP endpoint, and what to ask for. */
export async function GET(request: Request, { params }: { params: Promise<{ path?: string[] }> }) {
  const path = ((await params).path ?? []).join("/");
  if (!PATHS.has(path)) return NextResponse.json({ error: "not_found" }, { status: 404 });
  const origin = getPublicOrigin(request);
  return NextResponse.json({
    resource: mcpResource(origin),
    authorization_servers: [origin],
    scopes_supported: DEFAULT_SCOPES,
    bearer_methods_supported: ["header"],
    resource_name: "Cosmos",
    resource_documentation: `${origin}/developers/guides/mcp`,
  }, { headers: { "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" } });
}
