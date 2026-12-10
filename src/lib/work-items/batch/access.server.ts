/**
 * Who may touch a batch, and how it is loaded. Every batch route and the
 * commit service go through both.
 */
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db/client";
import type { AuthContext } from "@/lib/rbac/check";
import { refuseApiKey } from "@/lib/auth/key-gate";
import { requireProjectVisible } from "@/lib/rbac/require-project-read";
import { requireAccess } from "@/lib/abac/require-access";
import { ProblemError } from "@/lib/openapi/problem";

export interface BatchKey {
  orgId: string;
  projectId: string;
  batchId: string;
}

export const BATCH_API_KEY_REFUSAL = "Plans of many work items are made in the app. An API key can't use them.";

/**
 * Browser only (no API key of any scope), the project visible to the caller,
 * and ITEM_CREATE there (its policies applied, as a create by the caller).
 */
export async function batchGate(ctx: AuthContext, projectId: string): Promise<void> {
  refuseApiKey(ctx, BATCH_API_KEY_REFUSAL);
  await requireProjectVisible(ctx, projectId);
  await requireAccess(ctx, "ITEM_CREATE", { createdById: ctx.userId, assigneeId: null, projectId });
}

/** The batch, if the caller made it. Anyone else's is "not found". */
export async function loadOwnBatch(db: Prisma.TransactionClient | typeof prisma, ctx: AuthContext, key: BatchKey) {
  const batch = await db.workItemBatch.findFirst({
    where: { id: key.batchId, orgId: key.orgId, projectId: key.projectId, createdById: ctx.userId },
  });
  if (!batch) throw new ProblemError(404, "not_found", "Plan not found");
  return batch;
}
