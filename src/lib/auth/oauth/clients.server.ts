/**
 * The apps that can ask to connect, and how Cosmos learns about one.
 *
 *  - Client ID Metadata Documents: the client_id is an https URL, and the JSON
 *    it serves names the app and its redirect addresses. Preferred: the host
 *    is a real identity, and nothing has to register.
 *  - Dynamic registration (RFC 7591), for clients that don't do that yet.
 *
 * Every client is public: PKCE proves it, and no secret is issued. What a
 * client calls itself is unverified either way, so the consent screen always
 * shows the host it comes from or sends people to beside it.
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { OAuthClient } from "@prisma/client";
import { prisma } from "@/lib/db/client";
import { OutboundRefused, requestPublicUrl, type RequestOptions } from "@/lib/security/outbound-post.server";
import { OAuthError } from "./error";
import { isAllowedRedirectUri } from "./redirect-uri";

const REFRESH_METADATA_MS = 60 * 60 * 1000;
const MAX_METADATA_CHARS = 20_000;
/** A self-registered client nobody ever approved is dropped after this. */
const UNUSED_CLIENT_MS = 30 * 24 * 60 * 60 * 1000;

const RedirectUris = z
  .array(z.string())
  .min(1)
  .max(20)
  .refine((uris) => uris.every(isAllowedRedirectUri), "redirect_uris must be https, or http on localhost");

/** One line of printable text: it is shown to people deciding whether to trust it. */
const ClientName = z
  .string()
  .transform((s) => s.replace(/[\p{C}\p{Zl}\p{Zp}]/gu, "").trim().slice(0, 100))
  .pipe(z.string().min(1));

const Metadata = z.object({
  client_id: z.string(),
  client_name: ClientName,
  redirect_uris: RedirectUris,
  token_endpoint_auth_method: z.string().optional(),
});

/** Is this client_id a metadata document's address? https, with a path, nothing that hides the host. */
export function isMetadataClientId(clientId: string): boolean {
  if (!clientId.startsWith("https://") || clientId.length > 500) return false;
  try {
    const u = new URL(clientId);
    return u.pathname !== "/" && !u.username && !u.password && !u.hash && u.href === clientId;
  } catch {
    return false;
  }
}

/** Fetch options a test may replace (no DNS, a local address). */
type Dial = Pick<RequestOptions, "resolve" | "allowAddress">;

/**
 * The client behind `client_id`, its metadata fetched when it is a document
 * (at most once an hour). The fetch goes through the pinned outbound sender, so
 * an address inside the network, however it is spelled or resolved, and a
 * redirect, are refused. Throws invalid_client.
 */
export async function resolveClient(clientId: string, dial: Dial = {}): Promise<OAuthClient> {
  const known = await prisma.oAuthClient.findUnique({ where: { clientId } });
  if (known?.disabledAt) throw new OAuthError("invalid_client", "This app has been turned off on this Cosmos instance.");
  if (!isMetadataClientId(clientId)) {
    if (!known) throw new OAuthError("invalid_client", "Cosmos doesn't know this app. Remove the connection in the app and add it again.");
    return known;
  }
  if (known?.metadataFetchedAt && Date.now() - known.metadataFetchedAt.getTime() < REFRESH_METADATA_MS) return known;

  const meta = await fetchMetadata(clientId, dial);
  const data = { name: meta.client_name, redirectUris: meta.redirect_uris, metadataFetchedAt: new Date() };
  return prisma.oAuthClient.upsert({
    where: { clientId },
    create: { clientId, registrationType: "CIMD", ...data },
    update: data,
  });
}

async function fetchMetadata(clientId: string, dial: Dial) {
  let body: string;
  try {
    const res = await requestPublicUrl(clientId, {
      method: "GET",
      headers: { Accept: "application/json", "User-Agent": "Cosmos" },
      timeoutMs: 5_000,
      maxBody: MAX_METADATA_CHARS,
      ...dial,
    });
    if (res.status !== 200 || res.truncated) throw new OutboundRefused("unusable answer");
    body = res.body;
  } catch {
    throw new OAuthError("invalid_client", "Cosmos couldn't read this app's details from its client_id address.");
  }
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    json = null;
  }
  const parsed = Metadata.safeParse(json);
  // The document must name itself, or one site could speak for another's client.
  if (!parsed.success || parsed.data.client_id !== clientId) {
    throw new OAuthError("invalid_client", "This app's details at its client_id address aren't valid.");
  }
  if (parsed.data.token_endpoint_auth_method && parsed.data.token_endpoint_auth_method !== "none") {
    throw new OAuthError("invalid_client", "Cosmos supports public clients only (token_endpoint_auth_method: none).");
  }
  return parsed.data;
}

const Registration = z.object({ client_name: ClientName.optional().catch(undefined), redirect_uris: z.array(z.string()).min(1).max(20) });

/** RFC 7591. Answers as a public client whatever auth method was asked for, as §3.2.1 allows. */
export async function registerClient(input: unknown) {
  const parsed = Registration.safeParse(input);
  if (!parsed.success) throw new OAuthError("invalid_client_metadata", "redirect_uris must list 1 to 20 addresses");
  const uris = RedirectUris.safeParse(parsed.data.redirect_uris);
  if (!uris.success) throw new OAuthError("invalid_redirect_uri", "redirect_uris must be https, or http on localhost");

  await prisma.oAuthClient.deleteMany({
    where: { registrationType: "DCR", createdAt: { lt: new Date(Date.now() - UNUSED_CLIENT_MS) }, grants: { none: {} } },
  });
  const client = await prisma.oAuthClient.create({
    data: {
      clientId: randomUUID(),
      registrationType: "DCR",
      name: parsed.data.client_name ?? "Unnamed app",
      redirectUris: uris.data,
    },
  });
  return {
    client_id: client.clientId,
    client_id_issued_at: Math.floor(client.createdAt.getTime() / 1000),
    client_name: client.name,
    redirect_uris: client.redirectUris,
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
  };
}

/** The host that vouches for a client, when one does: a metadata document's. Null for a self-registered one. */
export function clientHost(client: Pick<OAuthClient, "clientId" | "registrationType">): string | null {
  return client.registrationType === "CIMD" ? new URL(client.clientId).host : null;
}

/** Is this client on the org's list? By its client_id, or the host of a metadata document. */
export function clientAllowed(
  client: Pick<OAuthClient, "clientId" | "registrationType">,
  settings: { clientAllowlistOnly: boolean; allowedClients: readonly string[] },
): boolean {
  if (!settings.clientAllowlistOnly) return true;
  const host = clientHost(client);
  return settings.allowedClients.includes(client.clientId) || (host !== null && settings.allowedClients.includes(host));
}
