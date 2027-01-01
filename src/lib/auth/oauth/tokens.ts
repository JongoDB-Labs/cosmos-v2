/**
 * OAuth secrets: opaque random strings, shown once and kept only as SHA-256
 * hashes, so there is no signing key to look after and a database copy holds
 * nothing that works. Shapes are `classifyBearer`'s (lib/auth/bearer.ts).
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { OAuthTokenKind, Prisma } from "@prisma/client";

export const ACCESS_TOKEN_SECONDS = 60 * 60;
export const CODE_SECONDS = 60;
/** How long the consent screen waits for an answer. */
export const REQUEST_SECONDS = 15 * 60;

/** For random secrets with 256 bits of their own, as API keys are kept: there is no password to slow a guesser down on. */
export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

const TAG: Record<OAuthTokenKind, "oat" | "ort"> = { ACCESS: "oat", REFRESH: "ort" };
const TOKEN = /^cosmos_(oat|ort)_([0-9a-f]+)_(\S+)$/;

export function splitToken(token: string): { kind: OAuthTokenKind; prefix: string; secret: string } | null {
  const m = TOKEN.exec(token);
  return m ? { kind: m[1] === "oat" ? "ACCESS" : "REFRESH", prefix: m[2], secret: m[3] } : null;
}

/** Write a token row and return the token. The one moment its plain text exists. */
export async function mintToken(
  db: Pick<Prisma.TransactionClient, "oAuthToken">,
  input: { grantId: string; kind: OAuthTokenKind; expiresAt: Date },
): Promise<string> {
  const prefix = randomBytes(9).toString("hex");
  const secret = randomBytes(32).toString("base64url");
  await db.oAuthToken.create({ data: { ...input, prefix, tokenHash: sha256(secret) } });
  return `cosmos_${TAG[input.kind]}_${prefix}_${secret}`;
}

export function newCode(): { code: string; codeHash: string } {
  const code = randomBytes(32).toString("base64url");
  return { code, codeHash: sha256(code) };
}

/** PKCE (RFC 7636), S256 only: a 43-character base64url digest. */
export const isS256Challenge = (s: string) => /^[A-Za-z0-9_-]{43}$/.test(s);

export function verifierMatches(verifier: string, challenge: string): boolean {
  if (!/^[A-Za-z0-9\-._~]{43,128}$/.test(verifier)) return false;
  return safeEqual(createHash("sha256").update(verifier).digest("base64url"), challenge);
}
