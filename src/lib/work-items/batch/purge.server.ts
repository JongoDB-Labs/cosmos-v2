import { prisma } from "@/lib/db/client";

/** Drafts and discarded plans nobody touched for this long are deleted. Committed ones are kept. */
export const BATCH_PURGE_AFTER_DAYS = 30;

/**
 * Delete the draft and discarded plans untouched for 30 days. Committed plans
 * stay: they back the result page and the audit link. Idempotent.
 */
export async function purgeStaleBatches(now = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - BATCH_PURGE_AFTER_DAYS * 24 * 60 * 60 * 1000);
  const { count } = await prisma.workItemBatch.deleteMany({
    where: { status: { in: ["DRAFT", "DISCARDED"] }, updatedAt: { lt: cutoff } },
  });
  return count;
}
