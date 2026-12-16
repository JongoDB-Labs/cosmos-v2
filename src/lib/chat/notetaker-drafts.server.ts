import { prisma } from "@/lib/db/client";
import { isUuid } from "@/lib/ids";
import { DRAFT_TOOL, PROJECT_KEY_RE } from "@/lib/assistant/artifacts";
import { isRefusal, usesSlot } from "@/lib/ai/item-creating";
import { configuredPublicOrigin } from "@/lib/integrations/microsoft/hosts";

/**
 * The Note-taker's link line: the runner, never the model, tells the channel
 * that the rest of the action items went into a draft, and where it is.
 *
 * Only drafts STARTED in this run get a line, and only ones in the channel's
 * project, by the invoker, on this channel, still a draft. So the line never
 * names another project or another person's draft, and its count holds only
 * this run's rows.
 */

interface ToolCallLike {
  name: string;
  arguments: Record<string, unknown>;
  result: unknown;
}

/** Exactly the line `draftLinkLines` builds, in both forms. */
const LINE_RE = new RegExp(
  `^I drafted \\d+ (more )?items? for <@[0-9a-fA-F-]{36}> to review(: \\[Review the plan\\]\\(\\S+\\)|, under Plan items in project \\S+) \\(only they can open it\\)\\.$`,
);

export async function draftLinkLines(args: {
  toolCalls: readonly ToolCallLike[];
  orgId: string;
  orgSlug: string;
  channelId: string;
  channelProjectId: string | null;
  invokerUserId: string;
}): Promise<string[]> {
  if (!args.channelProjectId) return [];
  const ids: string[] = [];
  for (const c of args.toolCalls) {
    if (c.name !== DRAFT_TOOL || c.arguments?.batchId !== undefined || isRefusal(c.result)) continue;
    const id = (c.result as { batchId?: unknown } | null)?.batchId;
    if (isUuid(id) && !ids.includes(id)) ids.push(id);
  }
  if (ids.length === 0) return [];
  const more = args.toolCalls.some((c) => c.name === "create_work_item" && usesSlot(c.name, c.result));
  let batches: { id: string; rows: unknown; project: { key: string } }[];
  try {
    batches = await prisma.workItemBatch.findMany({
      where: {
        id: { in: ids },
        orgId: args.orgId,
        projectId: args.channelProjectId,
        createdById: args.invokerUserId,
        conversationId: args.channelId,
        source: "ASSISTANT",
        status: "DRAFT",
      },
      select: { id: true, rows: true, project: { select: { key: true } } },
    });
  } catch (err) {
    console.warn("[notetaker] draft link lookup failed:", err instanceof Error ? err.message : String(err));
    return [];
  }
  const byId = new Map(batches.map((b) => [b.id, b]));
  const origin = configuredPublicOrigin();
  const lines: string[] = [];
  for (const id of ids) {
    const b = byId.get(id);
    if (!b) continue;
    const n = Array.isArray(b.rows) ? b.rows.length : 0;
    const key = b.project.key;
    // A key the link can't carry gets no line (it would break the link and the strip).
    if (n === 0 || !PROJECT_KEY_RE.test(key)) continue;
    const head = `I drafted ${n} ${more ? "more " : ""}item${n === 1 ? "" : "s"} for <@${args.invokerUserId}> to review`;
    lines.push(
      origin
        ? `${head}: [Review the plan](${origin}/${encodeURIComponent(args.orgSlug)}/projects/${key}/plan-items/${id}) (only they can open it).`
        : `${head}, under Plan items in project ${key} (only they can open it).`,
    );
  }
  return lines;
}

/**
 * A line as it reads on screen: no zero-width or control characters, every run
 * of spaces (NBSP and other Unicode spaces too) as one space, trimmed. Markdown
 * shows these the same, so a copy that differs only here is still a copy.
 */
function asRendered(line: string): string {
  return line
    .normalize("NFKC")
    .replace(/[\u200B-\u200D\u2060\uFEFF\u00AD]|[\u0000-\u0008\u000B-\u001F\u007F]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Removes every line that reads as the server's link line, and the blank line
 * before it. Applied to the Note-taker's past messages before they go into a
 * later model prompt (the line holds the project key and the draft id), and to
 * the model's own text before it is posted, so a line in this format in the
 * Note-taker's post is always the server's.
 */
export function stripDraftLinkLines(content: string): string {
  const lines = content.split("\n");
  const out: string[] = [];
  for (const line of lines) {
    if (LINE_RE.test(asRendered(line))) {
      if (out.length > 0 && out[out.length - 1].trim() === "") out.pop();
      continue;
    }
    out.push(line);
  }
  return out.join("\n");
}

/** Closes an unclosed code fence, so a line added after `body` is not swallowed by it. */
export function closeOpenFence(body: string): string {
  const fences = body.split("\n").filter((l) => l.startsWith("```")).length;
  return fences % 2 === 1 ? `${body}\n\`\`\`` : body;
}
