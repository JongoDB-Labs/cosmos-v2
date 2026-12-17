import { notFound, redirect } from "next/navigation";
import { prisma } from "@/lib/db/client";
import { getAuthContext } from "@/lib/auth/session";
import { canReadProject } from "@/lib/rbac/project-access";
import { canReadInProject } from "@/lib/rbac/require-project-read";
import { escapeLike } from "@/lib/query/like";
import { boardHref, isPlainObject, isSlotKey, isTeamLayout, SLOT_BOARD_TYPE, slotBoard } from "@/lib/projects/team-layout";
import { loadTeamLayoutInput } from "@/lib/projects/team-layout.server";
import { SlotEmptyState } from "./slot-empty-state";

type PageParams = { params: Promise<{ orgSlug: string; projectKey: string; slot: string }> };

/** The slot page's body: a visible board that fills the slot is redirected to; else the empty state. */
export async function SlotPageContent({ params }: PageParams) {
  const { orgSlug, projectKey, slot } = await params;
  const ctx = await getAuthContext(orgSlug);
  if (!ctx) redirect("/");

  const project = await prisma.project.findFirst({
    where: {
      orgId: ctx.orgId,
      key: { equals: escapeLike(projectKey), mode: "insensitive" },
      archived: false,
    },
    select: { id: true, enabledFeatures: true, settings: true },
  });
  if (!project || !(await canReadProject(ctx, project.id))) notFound();
  if (!isTeamLayout(project) || !isSlotKey(slot)) notFound();

  const base = `/${encodeURIComponent(orgSlug)}/projects/${encodeURIComponent(projectKey)}`;
  const { tabsInput, flags } = await loadTeamLayoutInput(ctx, project, base);
  // A stale link heals: a board the viewer can see fills the slot now.
  const filled = slotBoard(tabsInput.boards, slot, tabsInput.headerTeamId);
  if (filled) redirect(boardHref(base, filled));

  const type = SLOT_BOARD_TYPE[slot];
  const settings = isPlainObject(project.settings) ? project.settings : {};
  const disabledBoardTypes = Array.isArray(settings.disabledBoardTypes) ? settings.disabledBoardTypes : [];
  const canCreate =
    flags.canCreateBoards &&
    (await canReadInProject(ctx, project.id, "BOARD_READ")) &&
    !disabledBoardTypes.includes(type);

  return (
    <SlotEmptyState
      base={base}
      orgId={ctx.orgId}
      projectId={project.id}
      slot={slot}
      type={type}
      canCreate={canCreate}
    />
  );
}
