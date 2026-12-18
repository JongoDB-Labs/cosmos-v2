// @vitest-environment node
//
// USMCPO-63: two creates that run without a request of their own. The Teams
// "Create Cosmos item" form shows the fixed text for a moved project, and
// feedback delivery to a moved project makes no ticket and leaves the item
// undelivered for a later run. Real database, own org each.
import crypto from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/db/client";
import { ensureFixtureStatuses } from "@/lib/testing/db-fixtures";
import { PROJECT_MOVED_TEXT } from "@/lib/projects/moved";
import { makeProject, setMarker } from "./moved-world";

const { getAiProviderStatus, runModelTurn } = vi.hoisted(() => ({ getAiProviderStatus: vi.fn(), runModelTurn: vi.fn() }));
vi.mock("@/lib/ai/ai-credentials", async (orig) => ({ ...(await orig<object>()), getAiProviderStatus }));
vi.mock("@/lib/ai/egress", async (orig) => ({ ...(await orig<object>()), runModelTurn }));
vi.mock("@/lib/integrations/teams-notify", async (orig) => ({ ...(await orig<object>()), teamsNotify: vi.fn(async () => {}) }));
vi.mock("@/lib/rag/embed", () => ({ storeEmbedding: async () => undefined }));

import { MS_CALENDAR } from "@/lib/integrations/microsoft/calendar-connect";
import { MS_TEAMS_APP } from "@/lib/integrations/microsoft/teams-app/identity.server";
import { handleActivity, type Activity } from "@/lib/integrations/microsoft/teams-app/handlers.server";
import { runFeedbackRemediation } from "@/lib/feedback/remediate";

const orgIds: string[] = [];
let alice: { id: string; email: string };

beforeAll(async () => {
  alice = await prisma.user.findFirstOrThrow({ where: { email: "alice@test.local" }, select: { id: true, email: true } });
  getAiProviderStatus.mockResolvedValue({
    provider: "anthropic",
    anthropic: { configured: false },
    openai: { configured: false, baseUrl: undefined, model: undefined },
    claudeOAuth: { connected: true },
  });
  runModelTurn.mockRejectedValue(new Error("AI egress disabled in tests: heuristic fallback expected"));
});

afterAll(async () => {
  await prisma.organization.deleteMany({ where: { id: { in: orgIds } } }).catch(() => undefined);
});

async function org(label: string) {
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const o = await prisma.organization.create({ data: { name: `moved ${label} ${stamp}`, slug: `moved-${label}-${stamp}` } });
  orgIds.push(o.id);
  await prisma.orgMember.create({ data: { orgId: o.id, userId: alice.id, role: "ADMIN" } });
  return { orgId: o.id, stamp };
}

describe("Teams form", () => {
  it("shows the fixed text for a moved project, and makes no ticket", async () => {
    const { orgId, stamp } = await org("teams");
    const TENANT = crypto.randomUUID();
    const oid = `oid-alice-${stamp}`;
    await prisma.integration.create({
      data: { orgId, provider: MS_CALENDAR, displayName: "Outlook Calendar", config: { tenantId: TENANT }, status: "ACTIVE", installedById: alice.id },
    });
    await prisma.integration.create({
      data: { orgId, provider: MS_TEAMS_APP, displayName: "Cosmos for Teams", config: {}, status: "ACTIVE", installedById: alice.id },
    });
    await prisma.connectorCredential.create({
      data: { orgId, provider: MS_CALENDAR, userId: alice.id, secretEnc: "sealed", meta: { tid: TENANT, oid, upn: alice.email, status: "connected" } },
    });
    if (!(await prisma.workItemType.findFirst({ where: { isBuiltIn: true, key: "software.task" } }))) {
      throw new Error("the seeded built-in task type is needed");
    }
    const oldP = await makeProject(orgId, "Acme old", "ACME");
    const newP = await makeProject(orgId, "New home", "NEW");
    await ensureFixtureStatuses(oldP.id);
    await setMarker(oldP.id, { projectId: newP.id, offset: 100, maxNumber: 50 });

    const activity: Activity = {
      type: "invoke",
      name: "composeExtension/submitAction",
      value: { commandId: "createItem", data: { projectId: `${orgId}:${oldP.id}`, type: "task", title: "From chat", description: "" } },
      channelId: "msteams",
      serviceUrl: "https://smba.trafficmanager.net/amer/",
      from: { aadObjectId: oid },
      channelData: { tenant: { id: TENANT } },
    };
    const r = await handleActivity(activity, "https://cosmos.example");
    expect(JSON.stringify(r.body)).toContain(PROJECT_MOVED_TEXT);
    expect(await prisma.workItem.count({ where: { projectId: oldP.id } })).toBe(0);
  });
});

describe("feedback delivery", () => {
  it("to a moved project makes no ticket, and the item stays undelivered", async () => {
    const { orgId } = await org("feedback");
    const oldP = await makeProject(orgId, "Acme old", "ACME");
    const newP = await makeProject(orgId, "New home", "NEW");
    await prisma.organization.update({
      where: { id: orgId },
      data: { settings: { autoRemediation: { enabled: true, projectIds: [oldP.id], defaultProjectId: oldP.id } } },
    });
    await setMarker(oldP.id, { projectId: newP.id, offset: 100, maxNumber: 50 });
    const item = await prisma.feedbackItem.create({
      data: { orgId, authorId: alice.id, type: "BUG", title: "[moved] cannot save", projectId: oldP.id },
      select: { id: true },
    });

    const summary = await runFeedbackRemediation(orgId, { actorUserId: alice.id, limit: 10 });
    expect(summary.items.find((i) => i.feedbackId === item.id)).toBeUndefined();
    expect(await prisma.workItem.count({ where: { orgId } })).toBe(0);
    const after = await prisma.feedbackItem.findUniqueOrThrow({ where: { id: item.id } });
    expect(after.deliveredAt).toBeNull();
    expect(after.workItemId).toBeNull();
    expect(after.status).toBe("OPEN");
  });

  it("control: the same setup without the marker delivers", async () => {
    const { orgId } = await org("feedback-ctl");
    const proj = await makeProject(orgId, "Plain", "ACME");
    await prisma.organization.update({
      where: { id: orgId },
      data: { settings: { autoRemediation: { enabled: true, projectIds: [proj.id], defaultProjectId: proj.id } } },
    });
    const item = await prisma.feedbackItem.create({
      data: { orgId, authorId: alice.id, type: "BUG", title: "[plain] cannot save", projectId: proj.id },
      select: { id: true },
    });
    const summary = await runFeedbackRemediation(orgId, { actorUserId: alice.id, limit: 10 });
    expect(summary.items.find((i) => i.feedbackId === item.id)).toBeDefined();
  });
});
