import { prisma } from "@/lib/db/client";
import { getAuthContext } from "@/lib/auth/session";
import { hasPermission, Permission } from "@/lib/rbac/permissions";
import { narrowBoards } from "@/lib/rbac/board-access";
import { boardManageFlags } from "@/lib/boards/board-manage-flags.server";
import { canReadProject } from "@/lib/rbac/project-access";
import { redirect, notFound } from "next/navigation";
import Link from "next/link";
import { cn } from "@/lib/utils";
import { buttonVariants } from "@/components/ui/button";
import { Settings, Upload, CalendarClock } from "lucide-react";
import { ProjectBoardTabs } from "./board-tabs";
import { cqlEnabled } from "@/lib/query/flag";
import { ClassificationBanner } from "@/components/security/classification-banner";
import { escapeLike } from "@/lib/query/like";
import { ProjectPageContext } from "@/components/assistant/page-context-registrars";
import { EMPTY_TEAM_LAYOUT_PREFS, isTeamLayout, type TeamLayoutPrefs } from "@/lib/projects/team-layout";
import { loadTeamLayoutInput } from "@/lib/projects/team-layout.server";
import { TeamLayoutProvider } from "@/components/projects/team-layout-context";
import { TeamPicker } from "@/components/projects/team-picker";
import { TeamLayoutTabs } from "./team-layout-tabs";

type LayoutParams = {
  params: Promise<{ orgSlug: string; projectKey: string }>;
  children: React.ReactNode;
};

export default async function ProjectLayout({
  params,
  children,
}: LayoutParams) {
  const { orgSlug, projectKey } = await params;

  const ctx = await getAuthContext(orgSlug);
  if (!ctx) redirect("/");

  const project = await prisma.project.findFirst({
    where: {
      orgId: ctx.orgId,
      key: { equals: escapeLike(projectKey), mode: "insensitive" },
      archived: false,
    },
    include: {
      boards: {
        orderBy: { sortOrder: "asc" },
        select: { id: true, name: true, type: true, slug: true, teamId: true, ownerId: true },
      },
    },
  });

  if (!project) notFound();

  // Visibility gate for the project HEADER: its name, its board strip and its
  // settings link. It is NOT the gate for the pages beneath it.
  //
  // A layout and its page render in parallel, and a layout that calls notFound()
  // does not stop the page's own output from being streamed in the same
  // response. So a page that loaded a restricted project's risks, goals or
  // members still sent them to a non-member, under a "not found" screen. Every
  // page under projects/[projectKey] therefore makes this same check itself
  // before it reads anything, and layout.test.tsx holds each one to it.
  //
  // notFound() rather than a forbidden screen: whether a restricted project
  // exists is not something a non-member should be able to confirm.
  if (!(await canReadProject(ctx, project.id))) notFound();

  // Top-level "Intervals" entry (project header, not the board strip). The label
  // is the generic term for every project type; the project's sector drives the
  // DEFAULT interval kind (Sprint/Phase/…) when managing them, not this label.
  // Accepts BOTH keys. "interval" is canonical — it is what TOGGLEABLE_FEATURES
  // permits and therefore the only one the settings UI can ever set. "cycle" is
  // the pre-rename key that existing projects still carry; gating on it alone
  // meant a project could never switch the button on from the UI, and gating on
  // "interval" alone would have hidden it on every project seeded before the
  // rename. The PUT filters unknown keys out, so a project holding only "cycle"
  // loses it on the next feature toggle — the migration alongside this backfills
  // "interval" so that cannot silently remove the button.
  const intervalEnabled =
    project.enabledFeatures.includes("interval") || project.enabledFeatures.includes("cycle");
  // Team layout (USMCPO-58): with the project's switch on, the header is seven
  // fixed tabs and a team picker, and the old strip's own reads below do not run.
  const teamLayout = isTeamLayout(project);
  const base = `/${orgSlug}/projects/${projectKey}`;
  let strip: React.ReactNode;
  let picker: React.ReactNode = null;
  let teams: { id: string; name: string }[] = [];
  let initialPrefs: TeamLayoutPrefs = EMPTY_TEAM_LAYOUT_PREFS;
  if (teamLayout) {
    const load = await loadTeamLayoutInput(ctx, project, base);
    teams = load.teams;
    initialPrefs = load.initialPrefs;
    strip = (
      <TeamLayoutTabs
        base={base}
        orgId={ctx.orgId}
        projectId={project.id}
        boards={load.tabsInput.boards}
        enabledFeatures={load.tabsInput.enabledFeatures}
        featureTabLabels={load.tabsInput.featureTabLabels}
        canManageBoards={load.flags.canManageBoards}
        canCreateBoards={load.flags.canCreateBoards}
        ownedBoardIds={load.flags.ownedBoardIds}
      />
    );
    if (teams.length > 0) picker = <TeamPicker base={base} boards={load.tabsInput.boards} />;
  } else {
    // The "Filters" tab (saved filters shared with this project) comes with the
    // query language, an org switch rather than a per-project feature.
    const queryLanguage = cqlEnabled(
      (await prisma.organization.findUnique({ where: { id: ctx.orgId }, select: { settings: true } }))?.settings,
    );

    // Which of this project's boards this person sees. A board with no team is
    // shared with the whole project — every board until someone assigns one — so
    // this is a no-op for existing projects.
    //
    // Goes through the shared helper rather than assembling a viewer here. The
    // sidebar used to be the ONLY surface applying this rule; now the API, the
    // board page and the agent apply it too, and they must all derive "may they
    // see it" the same way. A second derivation here is exactly how a board that
    // is hidden in the strip comes back through one of the others.
    const boards = await narrowBoards(ctx, project.id, project.boards);
    // Board create/delete/rename and who made which board: one rule for both
    // strips (`boardManageFlags`). A project manager without org-wide grants can
    // still manage boards; a VIEWER/GUEST doesn't see the create affordance.
    const { isProjectManager, canManageBoards, canCreateBoards, ownedBoardIds } = await boardManageFlags(
      ctx,
      project.id,
      boards,
    );
    // Who may set the PROJECT-WIDE default view (the tab everyone without a
    // personal override lands on). Mirrors the PUT …/projects/[projectId] gate
    // exactly: an org-wide PROJECT_UPDATE holder OR a MANAGER of this project.
    const canSetProjectDefault =
      hasPermission(ctx.permissions, Permission.PROJECT_UPDATE) || isProjectManager;

    // Per-user tab tailoring. Order / hidden / default / feature-labels are now
    // PER USER (each member tailors their own strip). The effective value for
    // each key is `user tabPrefs ?? Project.settings ?? natural default`, so a
    // manager's legacy Project.settings still seeds what a brand-new user sees,
    // and the user's own PUTs to …/tab-prefs override it. A board's NAME stays
    // shared (it's the board row) — only the view is personal.
    const userPrefs = await prisma.userPreferences.findUnique({
      where: { userId: ctx.userId },
      select: { tabPrefs: true },
    });
    const projectSettings = (project.settings as Record<string, unknown> | null) ?? {};
    const allTabPrefs =
      userPrefs?.tabPrefs && typeof userPrefs.tabPrefs === "object" && !Array.isArray(userPrefs.tabPrefs)
        ? (userPrefs.tabPrefs as Record<string, unknown>)
        : {};
    const tp =
      allTabPrefs[project.id] &&
      typeof allTabPrefs[project.id] === "object" &&
      !Array.isArray(allTabPrefs[project.id])
        ? (allTabPrefs[project.id] as Record<string, unknown>)
        : {};

    // Coercers that fall through user → project → default with the same defensive
    // shape-guards the props already relied on.
    const strArr = (v: unknown): string[] | undefined =>
      Array.isArray(v) ? (v as string[]) : undefined;
    const str = (v: unknown): string | undefined =>
      typeof v === "string" ? v : undefined;
    const strMap = (v: unknown): Record<string, string> | undefined =>
      typeof v === "object" && v !== null && !Array.isArray(v)
        ? (v as Record<string, string>)
        : undefined;

    const defaultTab = str(tp.defaultTab) ?? str(projectSettings.defaultTab) ?? null;
    const tabOrder = strArr(tp.tabOrder) ?? strArr(projectSettings.tabOrder) ?? [];
    const featureTabLabels =
      strMap(tp.featureTabLabels) ?? strMap(projectSettings.featureTabLabels) ?? {};
    const hiddenBoardIds =
      strArr(tp.hiddenBoardIds) ?? strArr(projectSettings.hiddenBoardIds) ?? [];
    const hiddenFeatureTabs =
      strArr(tp.hiddenFeatureTabs) ?? strArr(projectSettings.hiddenFeatureTabs) ?? [];
    // defaultBoardId stays a project-level baseline (legacy back-compat token).
    const defaultBoardId = str(projectSettings.defaultBoardId) ?? null;
    // The PROJECT-WIDE default token (manager baseline) on its own — NOT the
    // user-override blend above. Lets the tabs mark which tab is already the team
    // default so the "Set as default for everyone" action can hide on it.
    const projectDefaultTab = str(projectSettings.defaultTab) ?? null;

    strip = (
      <ProjectBoardTabs
        orgSlug={orgSlug}
        projectKey={projectKey}
        orgId={ctx.orgId}
        projectId={project.id}
        // Without `ownerId`: who made a board reaches the client only as
        // the yes/no answer in `ownedBoardIds`.
        boards={boards.map((b) => ({ id: b.id, name: b.name, type: b.type, slug: b.slug }))}
        enabledFeatures={queryLanguage ? [...project.enabledFeatures, "filters"] : project.enabledFeatures}
        canManageBoards={canManageBoards}
        canCreateBoards={canCreateBoards}
        ownedBoardIds={ownedBoardIds}
        canSetProjectDefault={canSetProjectDefault}
        defaultBoardId={defaultBoardId}
        defaultTab={defaultTab}
        projectDefaultTab={projectDefaultTab}
        hiddenBoardIds={hiddenBoardIds}
        hiddenFeatureTabs={hiddenFeatureTabs}
        tabOrder={tabOrder}
        featureTabLabels={featureTabLabels}
      />
    );
  }

  // Team layout puts identity and tabs in one wrapping block (USMCPO-98);
  // classic keeps them as direct children of the row, as before.
  const wrapTeam = (identity: React.ReactNode, tabs: React.ReactNode) =>
    teamLayout ? (
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1">
        {identity}
        {tabs}
      </div>
    ) : (
      <>
        {identity}
        {tabs}
      </>
    );

  return (
    // Same tree position whether the switch is on or off, so turning it on or
    // off never remounts the page.
    <TeamLayoutProvider
      key={project.id}
      teamLayout={teamLayout}
      orgId={ctx.orgId}
      projectId={project.id}
      teams={teams}
      initialPrefs={initialPrefs}
    >
      <div className="flex flex-col h-full">
        {/* Data-classification marking strip (FOUO+); renders nothing otherwise. */}
        <ClassificationBanner orgId={ctx.orgId} projectId={project.id} />
        {/* Tells the assistant which project is open (id checked server-side). */}
        <ProjectPageContext id={project.id} name={project.name} />

        {/* Project header AND the board tabs: one band.
            These were two stacked bands -- `px-4 py-3 border-b` here and the
            tabs' own `px-4 border-b` beneath -- measured at 53px and 37px on a
            live board, 90px before the board's own chrome even began. The
            identity sits left, the tabs scroll in the middle, the project
            actions sit right, and the band is one row (ffe324aa). Team layout
            wraps it when space is short (see below).

            The tabs keep their own `overflow-x-auto`; `min-w-0 flex-1` on that
            strip is what confines the scroll to it, so a project with many
            boards cannot push "Intervals" and the settings gear off screen. */}
        {/* Team layout only (USMCPO-98): identity and tabs share a wrapping
            block. The tabs keep at least 240px beside the name and scroll
            inside; with less room they wrap to their own line under it. The
            identity wraps the same way: when the key, name and team picker do
            not fit on one line, the picker moves under the name. The actions
            stay top right, one line tall (h-9, the tab height), so they line up
            with the first line either way. */}
        <div className={cn("flex items-center gap-3 border-b px-4 py-1.5", teamLayout && "items-start")}>
          {wrapTeam(
          <div className={cn("flex shrink-0 items-center gap-3", teamLayout && "min-h-9 min-w-0 shrink flex-wrap gap-y-1")}>
            <span className="text-xs font-mono bg-muted px-1.5 py-0.5 rounded text-muted-foreground">
              {project.key}
            </span>
            {/* This STAYS a heading, and the reason is not obvious: the board
                page — where a project actually lands — renders no title of its
                own, so this bar is the ONLY heading on it. Demoting it to a <p>
                left that page with no heading at all, which
                journey-create-project.spec.ts caught by asking for a heading
                named after the project after creating one.

                It does mean pages that DO set a PageShell title carry two h1s.
                Fixing that properly needs PageShell to take a heading level so a
                project page can be an h2 under this h1; that is a change to a
                component the whole app uses and wants its own pass. */}
            {/* Team layout caps the name so the tabs keep their room; the full
                name is on hover. */}
            <h1
              className={cn("text-lg font-semibold", teamLayout && "max-w-32 truncate")}
              title={teamLayout ? project.name : undefined}
            >
              {project.name}
            </h1>
            {picker}
          </div>,
          strip,
          )}

          <div className={cn("flex shrink-0 items-center gap-1", teamLayout && "h-9")}>
            {intervalEnabled && (
              <Link
                href={`/${orgSlug}/projects/${projectKey}/intervals`}
                aria-label={teamLayout ? "Intervals" : undefined}
                title={teamLayout ? "Intervals" : undefined}
                className={cn(buttonVariants({ variant: "ghost", size: teamLayout ? "icon-sm" : "sm" }), !teamLayout && "gap-1.5")}
              >
                <CalendarClock className="h-4 w-4" />
                {!teamLayout && "Intervals"}
              </Link>
            )}
            <Link
              href={`/${orgSlug}/projects/${projectKey}/import`}
              aria-label={teamLayout ? "Import" : undefined}
              title={teamLayout ? "Import" : undefined}
              className={cn(buttonVariants({ variant: "ghost", size: teamLayout ? "icon-sm" : "sm" }), !teamLayout && "gap-1.5")}
            >
              <Upload className="h-4 w-4" />
              {!teamLayout && "Import"}
            </Link>
            <Link
              href={`/${orgSlug}/projects/${projectKey}/settings`}
              aria-label="Project settings"
              className={cn(buttonVariants({ variant: "ghost", size: "icon-sm" }))}
            >
              <Settings className="h-4 w-4" />
            </Link>
          </div>
        </div>

        {/* Project content. overflow-y-auto + min-h-0 so CONTENT sub-pages
            (settings, milestones, OKRs, KPIs, goals — plain max-w blocks with no
            inner scroll) can scroll; board/kanban views are h-full and manage
            their OWN internal scroll, so they fill this box exactly and aren't
            affected. overflow-x-hidden keeps wide boards scrolling inside their
            own container, not this one. (Was overflow-hidden, which clipped every
            content sub-page.) */}
        {/* Team layout: this box is what scrolls under a Dashboard board, so it
            carries the keyboard room for the Claude button (globals.css). */}
        <div className={cn("flex-1 min-h-0 overflow-y-auto overflow-x-hidden", teamLayout && "board-scroll-room")}>
          {children}
        </div>
      </div>
    </TeamLayoutProvider>
  );
}
