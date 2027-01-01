import { methodNotAllowed, serveMcp } from "@/lib/mcp/server";

export async function POST(request: Request) {
  return serveMcp(request, { readonlyEndpoint: false });
}

// No event stream and no sessions: each request stands alone.
export const GET = () => methodNotAllowed();
export const DELETE = () => methodNotAllowed();
