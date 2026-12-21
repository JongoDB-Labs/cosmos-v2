import type { NextRequest } from "next/server";
import {
  MS_AUTHORITY_COOKIE,
  MS_STATE_COOKIE,
  microsoftAuthority,
  microsoftAuthorizeUrl,
  microsoftRedirectUri,
} from "@/lib/auth/microsoft";
import { getProviderConfig } from "@/lib/auth/provider-config";
import { cookieOptions, startConnect } from "@/lib/auth/connect-flow";

/** Connect Microsoft to the signed-in account (Profile, Sign-in methods). */
export async function POST(request: NextRequest) {
  let authority: string | null = null;
  return startConnect(request, "microsoft", {
    stateCookie: MS_STATE_COOKIE,
    authorizeUrl: async (state) => {
      const cfg = await getProviderConfig("microsoft");
      if (!cfg || !cfg.enabled) throw new Error("microsoft sign-in is not configured");
      authority = microsoftAuthority(cfg);
      return microsoftAuthorizeUrl({
        clientId: cfg.clientId,
        tenant: authority,
        state,
        redirectUri: microsoftRedirectUri(request),
      });
    },
    // The callback exchanges the code at the authority this round trip began
    // with, and knows it was a Connect (lib/auth/microsoft MS_AUTHORITY_COOKIE).
    decorate: (res, state) => {
      if (authority) res.cookies.set(MS_AUTHORITY_COOKIE, `${state}:${authority}:connect`, cookieOptions(5 * 60));
    },
  });
}
