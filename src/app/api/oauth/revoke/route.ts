import { NextResponse } from "next/server";
import { NO_STORE, oauthErrorResponse } from "@/lib/auth/oauth/error";
import { revokeByToken } from "@/lib/auth/oauth/grants.server";
import { oauthRateLimited, readForm, required } from "@/lib/auth/oauth/http";

/** RFC 7009: an app disconnects itself. 200 whether or not the token was real. */
export async function POST(request: Request) {
  const limited = oauthRateLimited(request, "token");
  if (limited) return limited;
  try {
    const param = await readForm(request);
    await revokeByToken(required(param("token"), "token"), param("client_id"));
    return new NextResponse(null, { status: 200, headers: NO_STORE });
  } catch (e) {
    return oauthErrorResponse(e);
  }
}
