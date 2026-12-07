import { prisma } from "@/lib/db/client";
import { Permission, hasPermission } from "@/lib/rbac/permissions";
import { embedText, toVectorLiteral } from "@/lib/rag/embed";
import { z } from "zod";
import { assertPermission, loadAuthContext, type ToolContext } from "./_ctx";
import { getReadableProjectIds } from "@/lib/work-items/query/scope";
import { readableContractsWhere } from "@/lib/crm/contract-scope";
import { readableMeetingsWhere } from "@/lib/meetings/meeting-reader";

const semanticSearchSchema = z.object({
  query: z.string().min(1).max(2000),
  types: z
    .array(z.enum(["note", "work_item", "contract", "meeting"]))
    .optional(),
  limit: z.number().int().min(1).max(25).optional(),
});

type ResultType = "note" | "work_item" | "contract" | "meeting";

interface SemanticHit {
  type: ResultType;
  id: string;
  title: string;
  snippet: string;
  similarity: number;
  url: string;
}

/**
 * Snippet builder — first ~240 chars of the body, single line, ellipsized.
 * Keeps the tool output compact for the model to summarize.
 */
function snippetOf(text: string | null | undefined): string {
  if (!text) return "";
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > 240 ? flat.slice(0, 240) + "…" : flat;
}

/**
 * Resolve the org's URL slug once per call so result deep links use the
 * human path (`/acme/notes/<id>`) the user is actually browsing.
 */
async function orgSlug(orgId: string): Promise<string> {
  const org = await prisma.organization.findUnique({
    where: { id: orgId },
    select: { slug: true },
  });
  return org?.slug ?? orgId;
}

/** A pgvector ANN row: the entity id + cosine similarity (1 - distance). */
interface VectorRow {
  id: string;
  similarity: number;
  // entity-specific projection fields follow (selected per table below)
  [k: string]: unknown;
}

export async function semanticSearch(
  input: Record<string, unknown>,
  ctx: ToolContext
) {
  // ORG_READ is the floor. Each type below is then asked its own read action
  // (NOTE_READ, ITEM_READ, CRM_READ, MEETING_READ) through the same helper its
  // REST list uses, so a type the caller can't read in the app returns nothing.
  const denied = await assertPermission(ctx, Permission.ORG_READ);
  if (denied) return denied;
  const auth = await loadAuthContext(ctx);
  if (!auth) return { error: "Insufficient permissions" };

  const parsed = semanticSearchSchema.safeParse(input);
  if (!parsed.success) {
    return {
      error: `Invalid input: ${parsed.error.issues.map((i) => i.message).join("; ")}`,
    };
  }
  const { query, types, limit } = parsed.data;
  const enabledTypes = new Set<ResultType>(
    types && types.length > 0 ? types : ["note", "work_item", "contract", "meeting"]
  );
  const cap = limit ?? 10;

  // Embed the query ONCE. The text is turned into a vector parameter — it is
  // never concatenated into SQL.
  const qv = toVectorLiteral(await embedText(query));

  const slug = await orgSlug(ctx.orgId);
  const hits: SemanticHit[] = [];

  // ── Notes ─────────────────────────────────────────────────────────────
  // As GET /notes: NOTE_READ, then
  //   orgId = ctx.orgId AND (
  //     (visibility = 'PRIVATE' AND authorId = ctx.userId)
  //     OR visibility IN ('ORG','PROJECT')
  //   )
  // (a note belongs to no project; see notes/access.ts). The vector ANN runs
  // WITHIN this filter.
  if (enabledTypes.has("note") && hasPermission(auth.permissions, Permission.NOTE_READ)) {
    const rows = await prisma.$queryRawUnsafe<VectorRow[]>(
      `SELECT "id", "title", "content",
              1 - ("embedding" <=> $1::vector) AS similarity
         FROM "notes"
        WHERE "org_id" = $2::uuid
          AND "embedding" IS NOT NULL
          AND (
            ("visibility"::text = 'PRIVATE' AND "author_id" = $3::uuid)
            OR "visibility"::text IN ('ORG', 'PROJECT')
          )
        ORDER BY "embedding" <=> $1::vector
        LIMIT $4`,
      qv,
      ctx.orgId,
      ctx.userId,
      cap
    );
    for (const row of rows) {
      hits.push({
        type: "note",
        id: row.id,
        title: (row.title as string) || "(untitled note)",
        snippet: snippetOf(row.content as string),
        similarity: Number(row.similarity),
        url: `/${slug}/notes`,
      });
    }
  }

  // ── Work items ────────────────────────────────────────────────────────
  // Scope to projects the user is a member of, OR all projects in the org if
  // they're a privileged role (OWNER/ADMIN) — and then to what the CALLER's
  // context can read (getReadableProjectIds): a project-scoped API key's
  // ceiling and team-scoped projects. Those come from the request, not the DB
  // role, so without the intersection a key scoped to one project searched
  // every project its minter could. Narrowing only: nobody gains a project.
  if (enabledTypes.has("work_item")) {
    // Asked about ITEM_READ: no bit, or a rule denying a project, drops it.
    const readable = await getReadableProjectIds(auth, "ITEM_READ");
    const member = await prisma.orgMember.findUnique({
      where: { orgId_userId: { orgId: ctx.orgId, userId: ctx.userId } },
      select: { id: true, role: true },
    });
    let projectIds: string[] | null = null;
    if (member && (member.role === "OWNER" || member.role === "ADMIN")) {
      projectIds = null; // all projects in org
    } else if (member) {
      const projects = await prisma.projectMember.findMany({
        where: { orgMemberId: member.id },
        select: { projectId: true },
      });
      projectIds = projects.map((p) => p.projectId);
    } else {
      projectIds = [];
    }

    // null meant "all org projects": that is now exactly the readable set.
    const readableSet = new Set(readable);
    projectIds = projectIds === null ? readable : projectIds.filter((id) => readableSet.has(id));

    if (projectIds.length > 0) {
      // Only the readable project ids (bound as a uuid[] param).
      const rows = await prisma.$queryRawUnsafe<VectorRow[]>(
        `SELECT "id", "title", "description", "project_id" AS "projectId",
                "ticket_number" AS "ticketNumber",
                1 - ("embedding" <=> $1::vector) AS similarity
           FROM "work_items"
          WHERE "org_id" = $2::uuid
            AND "embedding" IS NOT NULL
            AND "project_id" = ANY($3::uuid[])
            AND "archived_at" IS NULL
          ORDER BY "embedding" <=> $1::vector
          LIMIT $4`,
        qv,
        ctx.orgId,
        projectIds,
        cap
      );
      for (const row of rows) {
        hits.push({
          type: "work_item",
          id: row.id,
          title: `#${row.ticketNumber} ${row.title}`,
          snippet: snippetOf(row.description as string),
          similarity: Number(row.similarity),
          url: `/${slug}/projects/${row.projectId}`,
        });
      }
    }
  }

  // ── Contracts ─────────────────────────────────────────────────────────
  // The contract list's own rule (`readableContractsWhere`): CRM_READ, and a
  // contract under a project only where CRM_READ passes there (team, key
  // scope, rules). The readable ids are found with that filter first and the
  // vector search runs within them.
  if (enabledTypes.has("contract") && hasPermission(auth.permissions, Permission.CRM_READ)) {
    const readableContracts = await prisma.contract.findMany({
      where: await readableContractsWhere(auth),
      select: { id: true },
    });
    const ids = readableContracts.map((c) => c.id);
    const rows = ids.length === 0 ? [] : await prisma.$queryRawUnsafe<VectorRow[]>(
      `SELECT "id", "title", "terms", "notes",
              1 - ("embedding" <=> $1::vector) AS similarity
         FROM "contracts"
        WHERE "org_id" = $2::uuid
          AND "embedding" IS NOT NULL
          AND "id" = ANY($4::uuid[])
        ORDER BY "embedding" <=> $1::vector
        LIMIT $3`,
      qv,
      ctx.orgId,
      cap,
      ids
    );
    for (const row of rows) {
      hits.push({
        type: "contract",
        id: row.id,
        title: row.title as string,
        snippet: snippetOf((row.terms as string) ?? (row.notes as string) ?? ""),
        similarity: Number(row.similarity),
        // No dedicated contracts page yet — CRM hosts them.
        url: `/${slug}/crm`,
      });
    }
  }

  // ── Meetings ──────────────────────────────────────────────────────────
  // The meeting list's own rule (`readableMeetingsWhere`): MEETING_READ on the
  // meeting's project (team, key scope, rules), and for a meeting under no
  // project, MEETING_READ with any rule on it. The snippet is drawn from the
  // transcript and AI summary, the most sensitive text in the record, so this
  // must never be wider than the list.
  if (enabledTypes.has("meeting") && hasPermission(auth.permissions, Permission.MEETING_READ)) {
    const readableMeetings = await prisma.syncMeeting.findMany({
      where: await readableMeetingsWhere(auth),
      select: { id: true },
    });
    const ids = readableMeetings.map((m) => m.id);
    const rows = ids.length === 0 ? [] : await prisma.$queryRawUnsafe<VectorRow[]>(
      `SELECT "id", "title", "notes", "transcript", "ai_summary" AS "aiSummary",
              1 - ("embedding" <=> $1::vector) AS similarity
         FROM "sync_meetings"
        WHERE "org_id" = $2::uuid
          AND "embedding" IS NOT NULL
          AND "id" = ANY($4::uuid[])
        ORDER BY "embedding" <=> $1::vector
        LIMIT $3`,
      qv,
      ctx.orgId,
      cap,
      ids
    );
    for (const row of rows) {
      hits.push({
        type: "meeting",
        id: row.id,
        title: (row.title as string) || "(untitled meeting)",
        snippet: snippetOf(
          (row.aiSummary as string) ?? (row.notes as string) ?? (row.transcript as string) ?? ""
        ),
        similarity: Number(row.similarity),
        url: `/${slug}/meetings`,
      });
    }
  }

  // Combine + sort by similarity + cap (each per-type query already capped, but
  // the cross-type merge needs a final global sort + slice).
  hits.sort((a, b) => b.similarity - a.similarity);
  const top = hits.slice(0, cap);

  return {
    query,
    count: top.length,
    results: top.map((h) => ({
      ...h,
      similarity: Math.round(h.similarity * 1000) / 1000,
    })),
  };
}
