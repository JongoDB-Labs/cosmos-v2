import { prisma } from "@/lib/db/client";
import { escapeLike } from "@/lib/query/like";

/**
 * The status of a project that `text` means: its key first, else its name.
 *
 * Key before name, so a name that is another status's key always means the same one.
 * The caller has checked that the project may be read.
 */
export async function statusNamed(projectId: string, text: string): Promise<{ key: string; name: string } | null> {
  const found = await prisma.workflowStatus.findMany({
    where: { projectId, archivedAt: null, OR: [{ key: text }, { name: { equals: escapeLike(text), mode: "insensitive" } }] },
    select: { key: true, name: true },
    orderBy: { sortOrder: "asc" },
  });
  return found.find((s) => s.key === text) ?? found[0] ?? null;
}
