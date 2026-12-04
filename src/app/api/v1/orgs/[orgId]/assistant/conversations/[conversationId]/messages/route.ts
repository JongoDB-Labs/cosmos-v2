import { NextRequest } from "next/server";
import type { Prisma } from "@prisma/client";
import { z } from "zod";

import { prisma } from "@/lib/db/client";
import { getAuthContext } from "@/lib/auth/session";
import { requirePermission, type AuthContext } from "@/lib/rbac/check";
import { Permission } from "@/lib/rbac/permissions";
import {
  success,
  created,
  handleApiError,
  getIpAddress,
  readJsonBody,
} from "@/lib/api-helpers";
import { logAudit } from "@/lib/audit";
import { checkRateLimit } from "@/lib/rate-limit/guard";
import { runAgentLoop, type AgentToolCall } from "@/lib/ai/agent-loop";
import { buildAssistantSystemPrompt } from "@/lib/ai/assistant-prompt";
import {
  parsePageContext,
  type PageContextAccepted,
  type PageContextInput,
} from "@/lib/ai/page-context";
import {
  generateConversationTitle,
  DEFAULT_CONVERSATION_TITLE,
} from "@/lib/ai/conversation-title";

const sendMessageSchema = z.object({
  content: z.string().min(1),
  // Optional per-request model override (e.g. "sonnet" | "opus" | "haiku").
  // Falls back to the server-wide default (env COSMOS_AI_MODEL) when absent.
  model: z.string().min(1).max(64).optional(),
});

type RouteParams = {
  params: Promise<{ orgId: string; conversationId: string }>;
};

const AI_MODEL_DEFAULT = process.env.COSMOS_AI_MODEL || "sonnet";
const ALLOWED_MODELS = new Set(["sonnet", "opus", "haiku"]);

/**
 * Persisted shape for `AssistantMessage.toolCalls`. We keep the okr-dashboard
 * field names (`name`, `arguments`, plus a synthetic `id` and the recorded
 * `result`) so any UI built off the existing data continues to parse. The
 * unified agent loop returns `AgentToolCall` in exactly this shape.
 */
type PersistedToolCall = AgentToolCall;

function renderHistoryForPrompt(
  messages: { role: string; content: string }[]
): string {
  // Render prior conversation as plain text. The model call is stateless
  // (runModelTurn is one request/response per turn, no session persistence) —
  // each request is independent, so we serialize the transcript into the
  // initial user prompt rather than relying on any upstream session.
  return messages
    .map((m) => {
      const tag =
        m.role === "USER" || m.role === "user"
          ? "User"
          : m.role === "ASSISTANT" || m.role === "assistant"
          ? "Assistant"
          : m.role;
      return `${tag}: ${m.content}`;
    })
    .join("\n\n");
}

export async function GET(request: NextRequest, { params }: RouteParams) {
  try {
    const { orgId, conversationId } = await params;
    const org = await prisma.organization.findUnique({ where: { id: orgId } });
    if (!org) return new Response("Not found", { status: 404 });

    const ctx = await getAuthContext(org.slug);
    if (!ctx) return new Response("Unauthorized", { status: 401 });
    requirePermission(ctx, Permission.CHAT_USE);

    const conversation = await prisma.assistantConversation.findFirst({
      where: { id: conversationId, orgId, userId: ctx.userId },
    });
    if (!conversation) return new Response("Not found", { status: 404 });

    const limit = Math.min(
      parseInt(request.nextUrl.searchParams.get("limit") ?? "50", 10),
      200
    );

    const messages = await prisma.assistantMessage.findMany({
      where: { conversationId },
      orderBy: { createdAt: "asc" },
      take: limit,
    });

    return success(messages);
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: NextRequest, { params }: RouteParams) {
  try {
    const { orgId, conversationId } = await params;
    const org = await prisma.organization.findUnique({ where: { id: orgId } });
    if (!org) return new Response("Not found", { status: 404 });

    const ctx = await getAuthContext(org.slug);
    if (!ctx) return new Response("Unauthorized", { status: 401 });
    requirePermission(ctx, Permission.CHAT_USE);

    const limited = checkRateLimit(request, "chat.message", ctx.userId, {
      capacity: 20,
      refillPerSecond: 0.5,
    });
    if (limited) return limited;

    const conversation = await prisma.assistantConversation.findFirst({
      where: { id: conversationId, orgId, userId: ctx.userId },
    });
    if (!conversation) return new Response("Not found", { status: 404 });

    const body = await readJsonBody(request);
    const data = sendMessageSchema.parse(body);
    // What the user has open, parsed on its own and leniently: it rides on
    // every message, so a bad part is dropped rather than failing the send.
    // Untrusted — the agent loop checks every id before using it.
    const pageContext = parsePageContext(
      body && typeof body === "object" ? (body as { context?: unknown }).context : undefined,
    );

    // Resolve the model: honor the per-request value when it's in our
    // allowlist, otherwise fall back to the env-configured default.
    const model =
      data.model && ALLOWED_MODELS.has(data.model)
        ? data.model
        : AI_MODEL_DEFAULT;

    await prisma.assistantMessage.create({
      data: {
        conversationId,
        role: "USER",
        content: data.content,
      },
    });

    const history = await prisma.assistantMessage.findMany({
      where: { conversationId },
      orderBy: { createdAt: "asc" },
      take: 50,
    });

    const transcriptHistory = history.map((m) => ({
      role: m.role,
      content: m.content,
    }));
    // The latest user message is already persisted above, so it's included in
    // the transcript. Serialize the whole thing into the loop's initial prompt.
    const initialPrompt = renderHistoryForPrompt(transcriptHistory);

    // Identity injection: tell Cosmo WHO the authenticated requesting user is so
    // it never has to ask "who are you / what's your id" and can resolve
    // "assign to me" to this user. Their OWN identity (not other members' PII);
    // the egress gate exposes system-prompt text, so this reaches the model.
    const actor = await prisma.user.findUnique({
      where: { id: ctx.userId },
      select: { displayName: true },
    });
    const systemPrompt = buildAssistantSystemPrompt({
      userId: ctx.userId,
      name: actor?.displayName ?? "",
      role: ctx.orgRole,
    });

    const wantsStream = (request.headers.get("accept") ?? "").includes(
      "text/event-stream",
    );

    const iterationCtx: IterationCtx = {
      orgId,
      userId: ctx.userId,
      // The caller's OWN AuthContext — for an API key that is the minting
      // user's permissions ∩ the key's scopes, plus its project ceiling. The
      // agent's tools are authorised against this, not rebuilt from userId.
      auth: ctx,
      conversationId,
      initialPrompt,
      // The user's own messages (never assistant text): fetch_url opens only a link
      // that appears in these. This turn's message is added explicitly, since the
      // history read above stops at the conversation's first 50 rows.
      userTexts: [...history.filter((m) => m.role === "USER").map((m) => m.content), data.content],
      systemPrompt,
      ipAddress: getIpAddress(request),
      model,
      // fail-closed: only an explicit COMMERCIAL org gets the permissive class.
      tenantClass: org.tenantClass === "COMMERCIAL" ? "commercial" : "gov",
      // Auto-title inputs: the conversation's current title (still the default
      // ⇒ never titled) and THIS turn's user message (the first, when default).
      priorTitle: conversation.title,
      userContent: data.content,
      pageContext,
    };

    if (wantsStream) {
      return runStreaming(iterationCtx);
    }

    return runBlocking(iterationCtx);
  } catch (error) {
    return handleApiError(error);
  }
}

interface IterationCtx {
  orgId: string;
  userId: string;
  /** The authenticated caller, as `getAuthContext` returned it. */
  auth: AuthContext;
  conversationId: string;
  /** The full transcript serialized into the loop's initial user prompt. */
  initialPrompt: string;
  /** The user's own messages in this conversation, for fetch_url's typed-link check. */
  userTexts: string[];
  /** Cosmo's system prompt for this request, with the requesting user's identity. */
  systemPrompt: string;
  ipAddress: string | undefined;
  model: string;
  /** The org's data-sensitivity class, mapped from Organization.tenantClass. */
  tenantClass: "gov" | "commercial";
  /** The conversation's title BEFORE this turn — default ⇒ eligible for auto-titling. */
  priorTitle: string;
  /** This turn's raw user message — the first exchange's user side when titling. */
  userContent: string;
  /** What the client says the user has open. Unchecked here; see page-context.ts. */
  pageContext: PageContextInput | undefined;
}

/**
 * Auto-title the conversation after the first exchange (Anthropic Claude Chat UX).
 * Fires ONCE: only while the title is still the default sentinel — once we store a
 * generated title, later turns short-circuit here. Generation runs through the
 * SAME egress chokepoint as the assistant (see conversation-title.ts). Returns the
 * new title (persisted) or null when it was skipped / generation yielded nothing.
 */
async function maybeGenerateTitle(
  ctx: IterationCtx,
  assistantText: string,
): Promise<string | null> {
  if (ctx.priorTitle !== DEFAULT_CONVERSATION_TITLE) return null;
  const title = await generateConversationTitle({
    orgId: ctx.orgId,
    userId: ctx.userId,
    conversationId: ctx.conversationId,
    tenantClass: ctx.tenantClass,
    model: ctx.model,
    firstUserMessage: ctx.userContent,
    firstAssistantMessage: assistantText,
  });
  if (!title) return null;
  await prisma.assistantConversation.update({
    where: { id: ctx.conversationId },
    data: { title },
  });
  return title;
}

async function runBlocking(ctx: IterationCtx): Promise<Response> {
  let contextAccepted: PageContextAccepted | undefined;
  const result = await runAgentLoop({
    orgId: ctx.orgId,
    userId: ctx.userId,
    auth: ctx.auth,
    tenantClass: ctx.tenantClass,
    conversationId: ctx.conversationId,
    systemPrompt: ctx.systemPrompt,
    initialPrompt: ctx.initialPrompt,
    userTexts: ctx.userTexts,
    model: ctx.model,
    pageContext: ctx.pageContext,
    ...(ctx.pageContext && { onPageContext: (a: PageContextAccepted) => { contextAccepted = a; } }),
  });

  // The transcript, not the final turn alone, so a blocking client stores the
  // same message a streaming one shows.
  const assistantMsg = await persistAssistantMessage(
    ctx,
    result.transcript,
    result.toolCalls,
  );
  // Auto-title after the first exchange (persists on the conversation). Non-
  // streaming clients pick the new title up on their next conversation-list fetch.
  await maybeGenerateTitle(ctx, result.text);
  // What of the page context was used, for clients that show it. Old clients ignore it.
  return created(contextAccepted ? { ...assistantMsg, contextAccepted } : assistantMsg);
}

function runStreaming(ctx: IterationCtx): Response {
  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      function send(event: Record<string, unknown>) {
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
        } catch {
          /* connection closed */
        }
      }

      try {
        // The unified loop streams the run's text via `onDelta` (cumulative
        // across every turn); forward each update as a `text` SSE event.
        // Tool calls are surfaced after the run as `tool_call_*` events so the
        // existing client event contract (text / tool_call_start /
        // tool_call_result / done / error) is preserved.
        let lastSent = "";
        const result = await runAgentLoop({
          orgId: ctx.orgId,
          userId: ctx.userId,
          auth: ctx.auth,
          tenantClass: ctx.tenantClass,
          conversationId: ctx.conversationId,
          systemPrompt: ctx.systemPrompt,
          initialPrompt: ctx.initialPrompt,
          userTexts: ctx.userTexts,
          model: ctx.model,
          pageContext: ctx.pageContext,
          // What of the page context was kept, before any text: the panel marks the
          // parts it could not use. Same event for missing and not-allowed.
          ...(ctx.pageContext && { onPageContext: (accepted: PageContextAccepted) => send({ type: "context", accepted }) }),
          onDelta: (textSoFar) => {
            // onDelta carries the cumulative text of the whole run. Emit only
            // the newly-appended slice so the client appends, not re-renders,
            // matching the previous per-delta `text` events.
            if (textSoFar.length <= lastSent.length) return;
            const delta = textSoFar.slice(lastSent.length);
            lastSent = textSoFar;
            if (delta) send({ type: "text", text: delta });
          },
        });

        // Surface tool calls (the loop returns them once the run completes).
        for (const tc of result.toolCalls) {
          send({
            type: "tool_call_start",
            id: tc.id,
            name: tc.name,
            arguments: tc.arguments,
          });
          send({ type: "tool_call_result", id: tc.id, result: tc.result });
        }

        // The transcript is what onDelta built up, so normally it is exactly
        // `lastSent`. Anything that never streamed (e.g. the tool-budget
        // fallback) is sent once here, before `done`.
        if (result.transcript.startsWith(lastSent) && result.transcript !== lastSent) {
          send({ type: "text", text: result.transcript.slice(lastSent.length) });
        }

        // Persist and finish with the transcript too. `done` REPLACES the
        // bubble's content, so sending the final turn alone made the preamble
        // the reader had just watched stream in vanish at the end.
        const assistantMsg = await persistAssistantMessage(
          ctx,
          result.transcript,
          result.toolCalls,
        );
        send({
          type: "done",
          messageId: assistantMsg.id,
          content: result.transcript,
          toolCalls: result.toolCalls,
        });

        // Auto-title AFTER `done` so the message renders immediately; the title
        // arrives as its own event a beat later (first exchange only — see
        // maybeGenerateTitle). A failure here never affects the delivered answer.
        try {
          const newTitle = await maybeGenerateTitle(ctx, result.text);
          if (newTitle) send({ type: "title", title: newTitle });
        } catch {
          /* titling is best-effort; the answer is already delivered */
        }
      } catch (err) {
        send({
          type: "error",
          message: err instanceof Error ? err.message : "Unknown error",
        });
      } finally {
        try {
          controller.close();
        } catch {
          /* already closed */
        }
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}

async function persistAssistantMessage(
  ctx: IterationCtx,
  text: string,
  toolCalls: PersistedToolCall[],
) {
  const toolCallsJson = toolCalls as unknown as Prisma.InputJsonValue;
  const assistantMsg = await prisma.assistantMessage.create({
    data: {
      conversationId: ctx.conversationId,
      role: "ASSISTANT",
      content: text,
      toolCalls: toolCallsJson,
    },
  });

  // Bump the conversation's updatedAt so it sorts to the top. The unified loop
  // is stateless (no upstream session), so AssistantConversation.cliSessionId
  // is no longer read or written — Phase 0 leaves the column unused.
  await prisma.assistantConversation.update({
    where: { id: ctx.conversationId },
    data: { updatedAt: new Date() },
  });

  await logAudit({
    orgId: ctx.orgId,
    userId: ctx.userId,
    action: "chat.message.sent",
    entity: "assistantMessage",
    entityId: assistantMsg.id,
    metadata: {
      conversationId: ctx.conversationId,
      toolCallCount: toolCalls.length,
      backend: "anthropic-sdk",
    } as unknown as Prisma.InputJsonValue,
    ipAddress: ctx.ipAddress,
  });
  return assistantMsg;
}
