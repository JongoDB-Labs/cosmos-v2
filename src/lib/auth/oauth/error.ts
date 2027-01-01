import { NextResponse } from "next/server";

/** An error in the shape OAuth clients read (RFC 6749 §5.2), never a Cosmos problem. */
export class OAuthError extends Error {
  constructor(
    readonly code:
      | "invalid_request" | "invalid_client" | "invalid_grant" | "invalid_scope" | "invalid_target"
      | "unauthorized_client" | "unsupported_grant_type" | "unsupported_response_type"
      | "access_denied" | "invalid_redirect_uri" | "invalid_client_metadata" | "server_error",
    message: string,
    readonly status = 400,
  ) {
    super(message);
    this.name = "OAuthError";
  }
}

/** Token responses, errors included, are never cached (RFC 6749 §5.1). */
export const NO_STORE = { "Cache-Control": "no-store", Pragma: "no-cache" };

export function errorResponse(e: unknown): NextResponse {
  if (e instanceof OAuthError) {
    return NextResponse.json({ error: e.code, error_description: e.message }, { status: e.status, headers: NO_STORE });
  }
  // Say nothing about what broke. The log gets only the kind of error: its
  // message can quote what the app sent.
  console.error("[oauth] failed:", e instanceof Error ? e.name : "unknown error");
  return NextResponse.json({ error: "server_error" }, { status: 500, headers: NO_STORE });
}
