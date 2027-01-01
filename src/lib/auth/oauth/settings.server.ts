import type { McpContentMode } from "@prisma/client";
import { prisma } from "@/lib/db/client";

export interface ApiAccessSettings {
  mcpServerEnabled: boolean;
  mcpWritesEnabled: boolean;
  mcpContentMode: McpContentMode;
  oauthGrantMaxDays: number;
  clientAllowlistOnly: boolean;
  allowedClients: string[];
}

/** An org with no row: connecting is off. */
export const API_ACCESS_DEFAULTS: ApiAccessSettings = {
  mcpServerEnabled: false,
  mcpWritesEnabled: true,
  mcpContentMode: "FULL",
  oauthGrantMaxDays: 90,
  clientAllowlistOnly: false,
  allowedClients: [],
};

export const API_ACCESS_SELECT = {
  mcpServerEnabled: true, mcpWritesEnabled: true, mcpContentMode: true,
  oauthGrantMaxDays: true, clientAllowlistOnly: true, allowedClients: true,
} as const;

export type OrgAccess = ApiAccessSettings & { tenantClass: "GOV" | "COMMERCIAL" };

/**
 * The org's settings as they apply. Connecting is off for a GOV-class org
 * whatever its row says: an outside app hands what it reads to a model outside
 * the accreditation boundary.
 */
export async function loadApiAccess(orgId: string): Promise<OrgAccess | null> {
  const org = await prisma.organization.findUnique({
    where: { id: orgId },
    select: { tenantClass: true, apiAccessSettings: { select: API_ACCESS_SELECT } },
  });
  if (!org) return null;
  const s = org.apiAccessSettings ?? API_ACCESS_DEFAULTS;
  return { ...s, mcpServerEnabled: s.mcpServerEnabled && org.tenantClass !== "GOV", tenantClass: org.tenantClass };
}
