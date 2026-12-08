// @vitest-environment node
//
// update_meeting and delete_meeting ask whether the meeting's project is
// visible to the caller on their own, not only through the meeting-read rule.
// The read rule is held true here so the visibility check is the only thing
// that can refuse: a hidden project reads as a missing meeting, and nothing
// is written.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { ForbiddenError } from "@/lib/rbac/check";

const ORG = "11111111-1111-4111-8111-111111111111";
const ME = "88888888-8888-4888-8888-888888888888";
const PROJECT = "a1111111-1111-4111-8111-111111111111";
const MEETING = "d1111111-1111-4111-8111-111111111111";

const h = vi.hoisted(() => ({
  visible: { value: false },
  update: vi.fn(async () => ({ id: "d1111111-1111-4111-8111-111111111111" })),
  remove: vi.fn(async () => ({})),
}));
vi.mock("@/lib/db/client", () => ({
  prisma: {
    syncMeeting: {
      findFirst: async () => ({ id: MEETING, projectId: PROJECT, createdById: ME }),
      update: h.update,
      delete: h.remove,
    },
  },
}));
vi.mock("@/lib/meetings/meeting-reader", () => ({
  canReadMeeting: async () => true,
  readableMeetingsWhere: async () => ({}),
}));
vi.mock("@/lib/rbac/require-project-read", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/rbac/require-project-read")>()),
  requireProjectVisible: async () => {
    if (!h.visible.value) throw new ForbiddenError("Access denied by policy");
  },
}));
vi.mock("@/lib/integrations/microsoft/calendar-sync.server", () => ({
  SYNCED_MEETING_FIELDS: ["title"],
  syncMeetingSoon: () => undefined,
}));

import { deleteMeeting, updateMeeting } from "./meetings";
import { stubToolCtx } from "@/lib/testing/tool-auth";
import { Permission } from "@/lib/rbac/permissions";

const ctx = stubToolCtx(ORG, ME, {
  permissions: Permission.MEETING_READ | Permission.MEETING_UPDATE | Permission.MEETING_DELETE,
});

beforeEach(() => {
  h.visible.value = false;
  h.update.mockClear();
  h.remove.mockClear();
});

describe("update/delete_meeting check the meeting's project is visible", () => {
  it("a hidden project reads as a missing meeting, and nothing is written", async () => {
    expect(await updateMeeting({ meetingId: MEETING, title: "x" }, ctx)).toEqual({ error: "Meeting not found" });
    expect(await deleteMeeting({ meetingId: MEETING }, ctx)).toEqual({ error: "Meeting not found" });
    expect(h.update).not.toHaveBeenCalled();
    expect(h.remove).not.toHaveBeenCalled();
  });

  it("a visible project goes through", async () => {
    h.visible.value = true;
    expect(await updateMeeting({ meetingId: MEETING, title: "x" }, ctx)).toMatchObject({ updated: true });
    expect(await deleteMeeting({ meetingId: MEETING }, ctx)).toMatchObject({ deleted: true });
  });
});
