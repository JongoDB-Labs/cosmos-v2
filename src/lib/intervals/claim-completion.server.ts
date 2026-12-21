import type { Prisma } from "@prisma/client";
import { ProblemError } from "@/lib/openapi/problem";

/**
 * The first write of a sprint's completion transaction (USMCPO-84): mark it
 * COMPLETED only if it is still ACTIVE, or refuse.
 *
 * Both completion paths read the sprint's items inside their transaction, so a
 * second Complete that passed the early ACTIVE check must not go on to read
 * what the first one left and overwrite its report (the only record of what
 * carried over). The conditional update takes the interval row's lock: a
 * second completion waits for the first to commit, then matches no row and is
 * refused, which rolls back everything it did. The report is written later in
 * the same transaction.
 */
export async function claimForCompletion(
  tx: Prisma.TransactionClient,
  sprint: { id: string; orgId: string; projectId: string },
): Promise<void> {
  const claimed = await tx.interval.updateMany({
    where: { id: sprint.id, orgId: sprint.orgId, projectId: sprint.projectId, status: "ACTIVE" },
    data: { status: "COMPLETED" },
  });
  if (claimed.count === 0) throw new ProblemError(409, "conflict", "Only active intervals can be completed");
}
