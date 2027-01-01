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
/** A client nobody ever approved is dropped after this: a document can be read again, a registration can't. */
const UNUSED_METADATA_MS = 24 * 60 * 60 * 1000;
const UNUSED_CLIENT_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_UNUSED_CLIENTS = 5_000;

/**
 * The addresses Cosmos will send to, of those a client lists. The rest are
 * left out rather than refused (RFC 7591 §3.2.1 lets a server change what was
 * asked for, and the answer says what was kept): one client may list every
 * address its desktop, web and phone versions use.
 */
const RedirectUris = z
  .array(z.string())
  .min(1)
  .max(20)
  .transform((uris) => uris.filter((uri) => uri.length <= 500 && isAllowedRedirectUri(uri)))
  .refine((uris) => uris.length > 0, "redirect_uris must include an https address, or http on localhost");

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

/** A client as an authorization request sees it, and how to keep it once that request has proved good. */
export interface ResolvedClient {
  name: string;
  registrationType: OAuthClient["registrationType"];
  redirectUris: string[];
  save(): Promise<OAuthClient>;
}

/**
 * The client behind `client_id`, its metadata fetched when it is a document
 * (at most once an hour). The fetch goes through the pinned outbound sender, so
 * an address inside the network, however it is spelled or resolved, and a
 * redirect, are refused. Throws invalid_client.
 *
 * Nothing is written until `save()`: anyone can serve any number of valid
 * documents, so merely naming one must not leave a row behind.
 */
export async function resolveClient(clientId: string, dial: Dial = {}): Promise<ResolvedClient> {
  const known = await prisma.oAuthClient.findUnique({ where: { clientId } });
  if (known?.disabledAt) throw new OAuthError("invalid_client", "This app has been turned off on this Cosmos instance.");
  const fresh = known?.metadataFetchedAt && Date.now() - known.metadataFetchedAt.getTime() < REFRESH_METADATA_MS;
  if (known && (fresh || !isMetadataClientId(clientId))) {
    return { name: known.name, registrationType: known.registrationType, redirectUris: known.redirectUris, save: async () => known };
  }
  if (!isMetadataClientId(clientId)) {
    throw new OAuthError("invalid_client", "Cosmos doesn't know this app. Remove the connection in the app and add it again.");
  }
  const meta = await fetchMetadata(clientId, dial);
  const data = { name: meta.client_name, redirectUris: meta.redirect_uris, metadataFetchedAt: new Date() };
  return {
    name: data.name, registrationType: "CIMD", redirectUris: data.redirectUris,
    save: async () => {
      if (!known) await makeRoomForClient();
      return prisma.oAuthClient.upsert({
        where: { clientId }, create: { clientId, registrationType: "CIMD", ...data }, update: data,
      });
    },
  };
}

/**
 * Before a new client is kept: drop the ones nobody approved, then refuse if
 * there are still too many. Apps someone has connected are never touched, so a
 * flood can at worst delay a brand-new app, not fill the disk.
 */
export async function makeRoomForClient(limit = MAX_UNUSED_CLIENTS): Promise<void> {
  const unused = { disabledAt: null, grants: { none: {} }, requests: { none: { expiresAt: { gt: new Date() } } } };
  await prisma.oAuthClient.deleteMany({
    where: {
      ...unused,
      OR: [
        { registrationType: "CIMD", metadataFetchedAt: { lt: new Date(Date.now() - UNUSED_METADATA_MS) } },
        { registrationType: "DCR", createdAt: { lt: new Date(Date.now() - UNUSED_CLIENT_MS) } },
      ],
    },
  });
  if ((await prisma.oAuthClient.count({ where: { grants: { none: {} } } })) >= limit) {
    throw new OAuthError("server_error", "Too many new apps are connecting right now. Try again later.", 503);
  }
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
  if (!uris.success) throw new OAuthError("invalid_redirect_uri", "redirect_uris must include an https address, or http on localhost");

  await makeRoomForClient();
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
