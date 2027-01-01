import { prisma } from "@/lib/db/client";
import { z } from "zod";
import { Permission } from "@/lib/rbac/permissions";
import { assertPermission, assertProjectRead, loadAuthContext, type ToolContext } from "./_ctx";
import { markedDocuments } from "@/lib/ai/whole-record.server";
import { keyMay } from "@/lib/rbac/key-role";
import { documentVisibilityWhere, readableDocument } from "@/lib/files/access";

/**
 * Document executor — lists a project's ingested documents, and reads one.
 * Org+project scoped. Mirrors `api/v1/orgs/[orgId]/projects/[projectId]/documents`
 * (GET). No dedicated DOC permission bit exists, so this uses PROJECT_READ
 * (the same gate the HTTP GET route enforces).
 */

function invalid(error: z.ZodError): { error: string } {
  return { error: `Invalid input: ${error.issues.map((i) => i.message).join("; ")}` };
}

const listSchema = z.object({
  projectId: z.string().uuid(),
  limit: z.number().int().positive().optional(),
});

export async function listDocuments(input: Record<string, unknown>, ctx: ToolContext) {
  const denied = await assertPermission(ctx, Permission.PROJECT_READ);
  if (denied) return denied;

  const parsed = listSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  const { projectId, limit } = parsed.data;

  const outOfScope = await assertProjectRead(ctx, projectId, "PROJECT_READ");
  if (outOfScope) return outOfScope;
  // assertProjectRead has already refused a context without one; this is the
  // same caller, needed here for the per-file rule.
  const auth = await loadAuthContext(ctx);
  if (!auth) return { error: "Insufficient permissions" };

  const documents = await prisma.document.findMany({
    // The per-FILE rule, as the HTTP list applies it: a restricted file is
    // hidden from the rest of its own project, and its title is often the
    // thing being kept back.
    where: { orgId: ctx.orgId, projectId, ...documentVisibilityWhere(auth, new Set([projectId])) },
    orderBy: { createdAt: "desc" },
    take: Math.min(limit ?? 50, 100),
    select: {
      id: true, projectId: true, uploadedById: true, contentType: true, format: true,
      status: true, size: true, pageCount: true, classificationLevel: true,
      title: true, createdAt: true, updatedAt: true,
    },
  });
  return { count: documents.length, documents };
}

const readSchema = z.object({ documentId: z.string().uuid(), startAt: z.number().int().min(0).optional() });
const MAX_TEXT = 40_000;

/**
 * A document's text, as Cosmos parsed it, in pieces. A marking
 * anywhere in the file refuses every piece (lib/ai/whole-record.server.ts).
 */
export async function getDocument(input: Record<string, unknown>, ctx: ToolContext) {
  const denied = await assertPermission(ctx, Permission.PROJECT_READ);
  if (denied) return denied;
  const parsed = readSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  const { documentId, startAt = 0 } = parsed.data;
  const auth = await loadAuthContext(ctx);
  const policyDoc = auth && (await readableDocument(ctx.orgId, documentId, auth));
  if (!auth || !policyDoc) return { error: "Document not found" };
  // One filed under no project asks what the org library does, ORG_READ, and
  // is outside whatever projects a caller is limited to.
  if (!policyDoc.projectId && (auth.projectScope || !keyMay(auth, "PROJECT_READ", "ORG_READ"))) return { error: "Document not found" };

  const document = await prisma.document.findFirst({
    where: { id: documentId, orgId: ctx.orgId },
    select: {
      id: true, projectId: true, title: true, contentType: true, format: true, status: true, pageCount: true,
      classificationLevel: true, createdAt: true, updatedAt: true,
      blocks: { where: { ordinal: { gte: startAt } }, orderBy: { ordinal: "asc" }, take: 2_000, select: { ordinal: true, text: true } },
    },
  });
  if (!document) return { error: "Document not found" };
  if ((await markedDocuments(ctx.orgId, [documentId])).length > 0) {
    return { error: "This document carries a classification marking, so its text can't be read here. Open it in Cosmos." };
  }
  const { blocks, ...rest } = document;
  let text = "";
  let nextStartAt: number | null = null;
  for (const b of blocks) {
    // One block is always returned, cut if it must be, so reading moves on.
    if (text && text.length + b.text.length > MAX_TEXT) { nextStartAt = b.ordinal; break; }
    text += `${text ? "\n\n" : ""}${b.text.slice(0, MAX_TEXT)}`;
  }
  if (nextStartAt === null && blocks.length === 2_000) nextStartAt = blocks[blocks.length - 1].ordinal + 1;
  return { document: { ...rest, text, nextStartAt } };
}
