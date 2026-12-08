// @vitest-environment node
//
// `expires_at` and the decision timestamps are TIMESTAMP(3) without a zone
// holding UTC wall-clock time. The button transitions compare and write them
// against the database clock in UTC, so a session in another time zone
// neither stretches a five-minute preview by hours nor stores times hours off.
import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";

vi.hoisted(() => {
  const url = new URL(process.env.DATABASE_URL ?? "postgres://localhost/none");
  url.searchParams.set("options", "-c TimeZone=America/New_York");
  process.env.DATABASE_URL = url.toString();
});
vi.mock("@/lib/audit", async (importOriginal) => ({ ...(await importOriginal<object>()), logAudit: vi.fn() }));

import { prisma } from "@/lib/db/client";
import { decideConfirmation } from "../confirmation";

const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
let orgId = "", userId = "", conversationId = "", afterMessageId = "";

async function previewRow(expiresInMs: number) {
  return (
    await prisma.assistantConfirmation.create({
      data: {
        id: crypto.randomUUID(), orgId, userId, conversationId, toolName: "delete_note", args: { noteId: "x" },
        argsHash: "a", idsHash: "b", targetCount: 1, afterMessageId, kid: "v1", clickable: true,
        expiresAt: new Date(Date.now() + expiresInMs),
      },
    })
  ).id;
}
const decide = (confirmationId: string, decision: "confirm" | "cancel") =>
  decideConfirmation({ orgId, userId, conversationId, confirmationId, decision, receipt: () => decision });

beforeAll(async () => {
  const [{ tz }] = await prisma.$queryRaw<{ tz: string }[]>`SELECT current_setting('TimeZone') AS tz`;
  expect(tz).toBe("America/New_York");
  orgId = (await prisma.organization.create({ data: { name: `tz ${stamp}`, slug: `tz-${stamp}` } })).id;
  userId = (await prisma.user.create({ data: { email: `tz-${stamp}@example.com`, displayName: "tz" } })).id;
  await prisma.orgMember.create({ data: { orgId, userId, role: "OWNER" } });
  conversationId = (await prisma.assistantConversation.create({ data: { orgId, userId } })).id;
  afterMessageId = (await prisma.assistantMessage.create({ data: { conversationId, role: "USER", content: "hi" } })).id;
});

afterAll(async () => {
  if (orgId) await prisma.organization.delete({ where: { id: orgId } }).catch(() => undefined);
  if (userId) await prisma.user.delete({ where: { id: userId } }).catch(() => undefined);
});

describe("a session in another time zone", () => {
  it.each(["confirm", "cancel"] as const)("%s: an expired preview is refused", async (decision) => {
    const id = await previewRow(-60_000);
    expect(await decide(id, decision)).toEqual({ ok: false, status: 409, state: "expired" });
  });

  it.each(["confirm", "cancel"] as const)("%s: an unexpired one is accepted, and its time is stored in UTC", async (decision) => {
    const id = await previewRow(60_000);
    expect((await decide(id, decision)).ok).toBe(true);
    const row = await prisma.assistantConfirmation.findUniqueOrThrow({ where: { id } });
    const written = decision === "confirm" ? row.approvedAt : row.cancelledAt;
    expect(Math.abs(written!.getTime() - Date.now())).toBeLessThan(10_000);
  });
});
