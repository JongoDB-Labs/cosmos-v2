import { Suspense } from "react";
import { prisma } from "@/lib/db/client";
import { getAuthContext } from "@/lib/auth/session";
import { redirect, notFound } from "next/navigation";
import { PmDashboard } from "@/components/pm-dashboard/pm-dashboard";
import { loadMilestonesWithDerived } from "@/lib/pm/schedule";
import { loadKpisWithDerived } from "@/lib/pm/kpi-derive";
import { loadClinsWithBurn } from "@/lib/pm/burn";
import { canViewPage } from "@/lib/nav/page-access";
import { getVisibleProjectIds, hiddenProjectIds } from "@/lib/rbac/project-access";
import { getReadableProjectIds } from "@/lib/work-items/query/scope";
import { moneyGate } from "@/lib/rbac/money-fields";
import { hasPermission, Permission } from "@/lib/rbac/permissions";
import type { AuthContext } from "@/lib/rbac/check";
import { ProgramCalendar } from "@/components/program-calendar/program-calendar";
import { togglesStorageKey } from "@/lib/program-calendar/overlays";
import { outlookOverlayStatus } from "@/lib/program-calendar/outlook.server";
import { canAttachToProject } from "@/lib/program-calendar/visibility";
import { NoPageAccess } from "@/components/ui/no-page-access";
import { PageShell, pageShellBoxClassName, type PageShellProps } from "@/components/ui/page-shell";
import { Skeleton } from "@/components/ui/skeleton";
import { HardHat } from "lucide-react";
import { headers } from "next/headers";
import { connection } from "next/server";
import { publicOriginFromHeaders } from "@/lib/auth/public-url";
import {
  programManagementEmbedUrl,
  programManagementSameSiteOrigin,
  programManagementSignInUrl,
} from "@/lib/pm/embed";
import { nameableProjectIds } from "@/lib/pm/allocation-totals.server";
import { loadPortfolioPeople, loadProjectCards, portfolioScope } from "@/lib/pm/portfolio.server";
import { ProjectCards } from "@/components/portfolio/project-cards";
import { PeopleView } from "@/components/portfolio/people-view";
import { ProjectPicker } from "./project-picker";
import { EmbeddedDashboard } from "./embedded-dashboard";
import { PortfolioViews, parsePortfolioView, portfolioHref, type PortfolioView } from "./program-views";

type PageParams = {
  params: Promise<{ orgSlug: string }>;
  // A repeated `?project=` arrives as an array; see `projectParam`.
  searchParams: Promise<{ project?: string | string[]; view?: string | string[] }>;
};

/** `?project=` as one key, or null. A repeated parameter counts as no project,
 *  for every view, the picker, the lookup and the outside dashboard's redirect. */
function projectParam(raw: string | string[] | undefined): string | null {
  return typeof raw === "string" && raw !== "" ? raw : null;
}

/**
 * Portfolio (was Program Management, USMCPO-60) — the one place program work
 * is read across the org.
 *
 * It replaces the org-wide PM Dashboard roll-up at /pm-dashboard and the old
 * /program-management address (both redirect here) and is the destination for the per-project PM Dashboard tab,
 * which is no longer offered on new projects. The rest of that migration --
 * folding the registers into the unified work-item ontology so a deliverable,
 * a milestone and a risk are one kind of record rather than six tables -- is
 * still ahead of us, which is what the notice below says out loud rather than
 * leaving the page to imply it is finished.
 *
 * Scope is a project picker, not a URL segment, because the question this page
 * answers ("how is the program doing") is asked of the portfolio as often as
 * of one project, and a segment forces a choice before the page can load.
 *
 * Four views (program-views.tsx): Projects (the default; one card per
 * project), People (everyone's allocation across projects), Overview (the
 * registers, or the outside dashboard where one is set) and Calendar (the
 * program calendar that used to live on each project's PM Dashboard tab,
 * brought here org-wide with its overlays; that tab is untouched).
 *
 * Cache Components: `params`, `searchParams` and the cookie read in
 * `getAuthContext` all live inside the <Suspense> boundary below. Awaiting any
 * of them in the default export breaks instant validation.
 */
export default function PortfolioPage({ params, searchParams }: PageParams) {
  return (
    <Suspense fallback={null}>
      <PortfolioLoading params={params} searchParams={searchParams} />
    </Suspense>
  );
}

/**
 * The skeleton must sit in the box the page arrives in, and that box depends on
 * the instance's PROGRAM_MANAGEMENT_EMBED_URL. A framed dashboard spans the
 * window, and the built-in page uses the default column. With one fixed
 * skeleton, an instance with a framed dashboard loaded narrow and then jumped
 * wide.
 *
 * `connection()` comes first because, under Cache Components, a plain
 * `process.env` read can be fixed at build time (see root-brand-provider.tsx),
 * and images are built without this variable. The dashboard layout already
 * reads the session above this page, so the page renders per request anyway.
 * This only makes the setting a request-time read.
 */
async function PortfolioLoading({ params, searchParams }: PageParams) {
  await connection();
  const embedded = programManagementEmbedUrl() !== null;
  const view = parsePortfolioView((await searchParams).view);
  return (
    <Suspense fallback={<PortfolioSkeleton embedded={embedded} view={view} />}>
      <PortfolioContent params={params} searchParams={searchParams} />
    </Suspense>
  );
}

/** The page's width, read by the page and its skeleton alike so they cannot
 *  disagree. Per instance, not per view, so switching views never jumps. */
function pageWidth(embedded: boolean): NonNullable<PageShellProps["maxWidth"]> {
  return embedded ? "full" : "7xl";
}

/**
 * Exported for its test only. Next treats the DEFAULT export as the page, so a
 * named export here changes nothing at runtime -- but it lets the test drive
 * the component that actually reads auth, scope and permissions, rather than
 * the Suspense shell, which has no behaviour to assert.
 */
export async function PortfolioContent({ params, searchParams }: PageParams) {
  const { orgSlug } = await params;
  const query = await searchParams;
  const view = parsePortfolioView(query.view);
  const requestedKey = projectParam(query.project);
  const ctx = await getAuthContext(orgSlug);
  if (!ctx) redirect("/");

  // Derived from the sidebar's own declaration rather than restated here --
  // two copies of one rule is how a page and its nav entry drift apart.
  if (!canViewPage(ctx.permissions, "/portfolio")) {
    return (
      // The skeleton's width, so the notice does not arrive in a narrower box.
      <PageShell title="Portfolio" maxWidth={pageWidth(programManagementEmbedUrl() !== null)}>
        <NoPageAccess what="the portfolio" />
      </PageShell>
    );
  }

  // The calendar is built in on every instance, framed dashboard or not, so it
  // is answered BEFORE the frame: an instance that shows an outside overview
  // still has this calendar, and the same-site move below is about signing
  // the frame in, which the calendar has no part in.
  if (view === "calendar") {
    return programCalendarView(ctx, orgSlug, requestedKey);
  }
  // Projects and People are built in on every instance too.
  if (view === "projects" || view === "people") {
    return portfolioView(ctx, orgSlug, view, requestedKey);
  }

  // An instance can show an outside dashboard here instead, while the
  // built-in page catches up (src/lib/pm/embed.ts). After the access check on
  // purpose: the frame is still this page, and who may open it does not
  // change because its content comes from elsewhere. Nothing below is loaded
  // for it -- the registers would be queried only to be thrown away.
  const embed = programManagementEmbedUrl();
  if (embed) {
    // Opened at an address on another site than the dashboard, the frame can
    // never be signed in, and every sign-in loops back to its sign-in page.
    // Go to this instance's address that shares the dashboard's site, when it
    // has one (src/lib/pm/embed.ts).
    //
    // `view=` is written even though Overview is not the default, so the move
    // lands on Overview. The reader's own `?project=` is forwarded as is; the
    // page it lands on applies the naming rule to it.
    const here = publicOriginFromHeaders(await headers());
    const there = here ? programManagementSameSiteOrigin(here) : null;
    if (there) redirect(there + portfolioHref(orgSlug, "overview", requestedKey, { explicitView: true }));
    // The frame is not filtered by project, and has no picker. A picked project
    // the reader may name is still kept in the view switch, so it survives
    // Projects -> Overview -> People. Nothing is read without `?project=`.
    const keptKey = requestedKey ? await nameableKey(ctx, requestedKey) : null;
    return (
      <PageShell
        tourAnchor="portfolio"
        title="Portfolio"
        maxWidth={pageWidth(true)}
        wrapActions
        actions={<PortfolioViews orgSlug={orgSlug} view="overview" projectKey={keptKey} />}
      >
        <EmbeddedDashboard src={embed.href} signInSrc={programManagementSignInUrl()?.href ?? embed.href} />
      </PageShell>
    );
  }

  const org = await prisma.organization.findUnique({
    where: { id: ctx.orgId },
    select: { name: true },
  });
  if (!org) notFound();

  const { visibleProjects, selected, scopeIds, goalScopeIds, milestoneScopeIds } = await programScope(
    ctx,
    requestedKey,
  );
  const selectedKey = selected?.key ?? null;

  // Money is gated separately from the page. Reading that a program has
  // slipped is a different question from reading what it is worth, and the
  // people who need the first are not always cleared for the second. The rule
  // is the registers' own (src/lib/rbac/money-fields.ts): FINANCE_READ, or
  // FINANCE_READ_PROJECT on the projects the viewer belongs to -- so it is
  // decided per project, and a portfolio can be partly visible.
  const seesMoneyOn = await moneyGate(ctx);
  const moneyIds = scopeIds.filter((id) => seesMoneyOn(id));
  const canSeeMoney = moneyIds.length > 0;

  const where = { orgId: ctx.orgId, projectId: { in: scopeIds } };
  const [milestones, kpis, goals, risks, deliverables, blockers, changes, clins] =
    await Promise.all([
      // Milestone status + completion derive from linked work items.
      loadMilestonesWithDerived(ctx.orgId, milestoneScopeIds),
      // KPI currentValue derives from execution for auto-source KPIs.
      loadKpisWithDerived(ctx.orgId, scopeIds),
      prisma.goal.findMany({
        where: { orgId: ctx.orgId, projectId: { in: goalScopeIds } },
        orderBy: { sortOrder: "asc" },
        select: { id: true, title: true, status: true, progress: true },
      }),
      prisma.risk.findMany({
        where: { ...where, status: { not: "CLOSED" } },
        orderBy: { score: "desc" },
        select: { id: true, code: true, title: true, level: true, status: true, score: true, escalate: true },
      }),
      prisma.deliverable.findMany({
        where,
        orderBy: { baselineDue: "asc" },
        select: { id: true, code: true, title: true, status: true, baselineDue: true, clin: true },
      }),
      prisma.blocker.findMany({
        where: { ...where, status: "OPEN" },
        orderBy: { createdAt: "asc" },
        select: {
          id: true,
          code: true,
          title: true,
          type: true,
          status: true,
          whatUnblocks: true,
          escalate: true,
          customerNotified: true,
        },
      }),
      prisma.changeRequest.findMany({
        where,
        orderBy: { createdAt: "desc" },
        select: {
          id: true,
          code: true,
          title: true,
          type: true,
          status: true,
          costImpact: true,
          scheduleDaysImpact: true,
          projectId: true,
        },
      }),
      // Not even queried for projects outside the viewer's finance access: CLIN
      // burn is contract value and funding, and the cheapest way to keep it out
      // of a payload is to never load it.
      canSeeMoney ? loadClinsWithBurn(ctx.orgId, moneyIds) : Promise.resolve([]),
    ]);

  return (
    <PageShell
      tourAnchor="portfolio"
      title="Portfolio"
      maxWidth={pageWidth(false)}
      description={
        selected
          ? `${selected.name} — schedule, risk and delivery`
          : `Every project in ${org.name} you can see — schedule, risk and delivery`
      }
      wrapActions
      actions={
        <>
          <PortfolioViews orgSlug={orgSlug} view="overview" projectKey={selectedKey} />
          <ProjectPicker orgSlug={orgSlug} projects={visibleProjects} selectedKey={selectedKey} view="overview" />
        </>
      }
    >
      <UnderConstruction />
      <PmDashboard
        // The PageShell above already carries the title and says what is in
        // scope, so this component does not repeat either.
        hideScopeHeading
        moneyWithheld={!canSeeMoney}
        moneyPartial={canSeeMoney && moneyIds.length < scopeIds.length}
        scope={{ kind: "org", orgId: ctx.orgId, orgName: selected ? selected.name : org.name }}
        data={{
          milestones: milestones.map((m) => ({
            id: m.id,
            title: m.title,
            status: m.status,
            dueDate: m.dueDate.toISOString(),
            actualDate: m.actualDate ? m.actualDate.toISOString() : null,
            completionPercent: m.completionPercent,
          })),
          kpis: kpis.map((k) => ({
            id: k.id,
            name: k.name,
            unit: k.unit,
            targetValue: k.targetValue,
            currentValue: k.currentValue,
            direction: k.direction,
            derived: k.derived,
          })),
          goals,
          risks,
          deliverables: deliverables.map((d) => ({
            id: d.id,
            code: d.code,
            title: d.title,
            status: d.status,
            clin: d.clin,
            baselineDue: d.baselineDue ? d.baselineDue.toISOString() : null,
          })),
          blockers,
          changes: changes.map((c) => ({
            id: c.id,
            code: c.code,
            title: c.title,
            type: c.type,
            status: c.status,
            // A change request's SCHEDULE impact is program information; its
            // COST impact is financial, so it is left out rather than the
            // whole row being dropped -- the slip is still worth seeing.
            ...(seesMoneyOn(c.projectId)
              ? { costImpact: c.costImpact != null ? Number(c.costImpact) : null }
              : {}),
            scheduleDaysImpact: c.scheduleDaysImpact,
          })),
          clins: clins.map((c) => ({
            id: c.id,
            code: c.code,
            title: c.title,
            value: c.value,
            burned: c.burned,
            percentConsumed: c.percentConsumed,
          })),
        }}
      />
    </PageShell>
  );
}

/**
 * `key` when it names a project the reader may name (the Projects and People
 * rule), else null. For the outside dashboard's view switch: one read for the
 * project, then the same org-wide access check the Projects view makes.
 */
async function nameableKey(ctx: AuthContext, key: string): Promise<string | null> {
  const project = await prisma.project.findFirst({
    where: { orgId: ctx.orgId, key, archived: false },
    select: { id: true },
  });
  if (!project) return null;
  return (await nameableProjectIds(ctx, [project.id])).has(project.id) ? key : null;
}

/**
 * Projects and People (USMCPO-60). Their own scope rule, the staffing
 * screen's: a project is named only when the reader can see it and passes
 * PROJECT_READ and ANALYTICS_READ on it (src/lib/pm/portfolio.server.ts).
 * Overview and Calendar keep `programScope` below, unchanged.
 */
async function portfolioView(
  ctx: AuthContext,
  orgSlug: string,
  view: Extract<PortfolioView, "projects" | "people">,
  requestedKey: string | null,
) {
  const embedded = programManagementEmbedUrl() !== null;
  const [org, scope] = await Promise.all([
    prisma.organization.findUnique({ where: { id: ctx.orgId }, select: { name: true } }),
    portfolioScope(ctx, requestedKey),
  ]);
  if (!org) notFound();
  const selectedKey = scope.selected?.key ?? null;
  const { people, teams } = await loadPortfolioPeople(ctx, scope);
  const cards = view === "projects" ? await loadProjectCards(ctx, scope, people, new Date()) : [];
  const where = scope.selected ? scope.selected.name : `every project in ${org.name} you can see`;

  return (
    <PageShell
      tourAnchor="portfolio"
      title="Portfolio"
      maxWidth={pageWidth(embedded)}
      description={view === "projects" ? `Projects: ${where}` : `People's allocation: ${where}`}
      wrapActions
      actions={
        <>
          <PortfolioViews orgSlug={orgSlug} view={view} projectKey={selectedKey} />
          <ProjectPicker
            orgSlug={orgSlug}
            projects={scope.nameable.map((p) => ({ key: p.key, name: p.name }))}
            selectedKey={selectedKey}
            view={view}
          />
        </>
      }
    >
      {view === "projects" ? (
        <ProjectCards orgSlug={orgSlug} cards={cards} />
      ) : (
        <PeopleView
          // Keyed by the picked project, so a team of one project can't stay
          // picked after switching to another.
          key={selectedKey ?? ""}
          orgSlug={orgSlug}
          projects={scope.nameable.map((p) => ({ projectId: p.id, key: p.key, name: p.name }))}
          people={people}
          teams={teams}
        />
      )}
    </PageShell>
  );
}

/**
 * The projects in scope for Overview and Calendar, shared by both so they
 * cannot disagree about what the reader may see. (Named from when this page
 * was Program Management; not renamed, to keep the diff small.)
 */
async function programScope(ctx: AuthContext, requestedKey: string | null) {
  // Every project the viewer may see, narrowed exactly as the Projects list
  // narrows it: a team-restricted project they are not on is absent from the
  // picker AND from every total below, not merely hidden from the dropdown.
  const all = await prisma.project.findMany({
    where: { orgId: ctx.orgId },
    orderBy: { name: "asc" },
    select: { id: true, key: true, name: true },
  });
  // Then the org's allow/deny rules, which the visibility check above does not
  // read: each register's own API refuses a project where a rule denies the
  // viewer ANALYTICS_READ, so this roll-up leaves that project out too, and
  // goals and milestones follow their own actions (OKR_READ, PROJECT_READ) as
  // their APIs do. Without this a rule that hid one project's risks from the
  // API still rolled them into the portfolio here.
  const [visibleIds, analyticsIds, okrIds, projectReadIds] = await Promise.all([
    getVisibleProjectIds(ctx, all.map((p) => p.id)),
    getReadableProjectIds(ctx, "ANALYTICS_READ"),
    getReadableProjectIds(ctx, "OKR_READ"),
    getReadableProjectIds(ctx, "PROJECT_READ"),
  ]);
  const analyticsReadable = new Set(analyticsIds);
  const visibleProjects = all.filter((p) => visibleIds.has(p.id) && analyticsReadable.has(p.id));

  // An unknown or unreadable ?project= falls back to the whole portfolio
  // rather than erroring: the key is in a URL people paste, and a project can
  // be renamed, archived or put behind a team after the link was shared.
  const selected = requestedKey
    ? (visibleProjects.find((p) => p.key === requestedKey) ?? null)
    : null;

  const scopeIds = selected ? [selected.id] : visibleProjects.map((p) => p.id);
  const okrReadable = new Set(okrIds);
  const projectReadable = new Set(projectReadIds);
  return {
    all,
    analyticsIds,
    visibleProjects,
    selected,
    scopeIds,
    goalScopeIds: scopeIds.filter((id) => okrReadable.has(id)),
    milestoneScopeIds: scopeIds.filter((id) => projectReadable.has(id)),
  };
}

/**
 * The program calendar, org-wide, with its overlays. A function the page
 * calls, not a component it renders, so the page's tree is the calendar's and
 * its test sees what the calendar is handed.
 *
 * Program events are read by the calendar itself, through the events API and
 * its rule (BOARD_READ, and only events on projects the reader may see), and
 * so is the Agile overlay, through its own route. What is loaded here is what
 * the calendar is handed:
 *
 * - Milestones, by the overview's rule: the projects in scope that the reader
 *   may read under PROJECT_READ, as the milestones API asks. The same loader
 *   as the overview, so an auto-dated milestone sits on the date it shows there.
 * - The event form's pickers, by the rules the project tab applies: teams on
 *   projects the reader can see, members still in the org, and deliverables on
 *   projects readable under ANALYTICS_READ, as the deliverables API asks.
 * - Where the reader's OWN Outlook connection stands, so the Outlook toggle
 *   can say "connect" before it is pressed. Their events are read by the
 *   calendar, through the Outlook route, for them alone.
 * - Whether a new event may be filed under the picked project, by the
 *   server's own rule (`canAttachToProject`, the check the create route makes).
 *   The picker offers every project the reader may see, and seeing one is not
 *   being allowed to add to its calendar.
 */
async function programCalendarView(ctx: AuthContext, orgSlug: string, requestedKey: string | null) {
  const embedded = programManagementEmbedUrl() !== null;
  const [org, scope, hidden] = await Promise.all([
    prisma.organization.findUnique({ where: { id: ctx.orgId }, select: { name: true } }),
    programScope(ctx, requestedKey),
    hiddenProjectIds(ctx),
  ]);
  if (!org) notFound();
  const { all, analyticsIds, visibleProjects, selected, milestoneScopeIds } = scope;
  const keyById = new Map(all.map((p) => [p.id, p.key]));

  const [teams, members, deliverables, milestones, outlook, canAttach] = await Promise.all([
    prisma.team.findMany({
      where: { orgId: ctx.orgId, ...(hidden.length ? { projectId: { notIn: hidden } } : {}) },
      select: { id: true, name: true },
      orderBy: { name: "asc" },
    }),
    prisma.orgMember.findMany({
      where: { orgId: ctx.orgId, removedAt: null },
      select: { id: true, user: { select: { displayName: true } } },
      orderBy: { joinedAt: "asc" },
    }),
    prisma.deliverable.findMany({
      // `Deliverable.projectId` is not nullable, so there is no org-level arm.
      where: { orgId: ctx.orgId, projectId: { in: analyticsIds } },
      select: { id: true, title: true },
      orderBy: { title: "asc" },
      take: 500,
    }),
    loadMilestonesWithDerived(ctx.orgId, milestoneScopeIds),
    outlookOverlayStatus(ctx.orgId, ctx.userId),
    selected ? canAttachToProject(ctx, selected.id) : Promise.resolve(false),
  ]);

  const owners = [
    ...teams.map((t) => ({ key: `team:${t.id}`, label: t.name })),
    ...members.map((m) => ({ key: `member:${m.id}`, label: m.user.displayName })),
  ];
  const selectedKey = selected?.key ?? null;

  return (
    <PageShell
      tourAnchor="portfolio"
      title="Portfolio"
      maxWidth={pageWidth(embedded)}
      description={
        selected
          ? `${selected.name} — program calendar`
          : `Program calendar for every project in ${org.name} you can see`
      }
      wrapActions
      actions={
        <>
          <PortfolioViews orgSlug={orgSlug} view="calendar" projectKey={selectedKey} />
          <ProjectPicker orgSlug={orgSlug} projects={visibleProjects} selectedKey={selectedKey} view="calendar" />
        </>
      }
    >
      <ProgramCalendar
        orgId={ctx.orgId}
        projectId={selected?.id}
        projectName={selected?.name}
        canAttach={canAttach}
        includeOrgEvents
        canCreate={hasPermission(ctx.permissions, Permission.BOARD_UPDATE)}
        owners={owners}
        deliverables={deliverables.map((d) => ({ id: d.id, name: d.title }))}
        overlays={{
          storageKey: togglesStorageKey(ctx.orgId, ctx.userId),
          orgSlug,
          milestones: milestones.map((m) => ({
            id: m.id,
            title: m.title,
            dueDate: m.dueDate.toISOString(),
            projectKey: keyById.get(m.projectId) ?? "",
          })),
          outlook,
        }}
      />
    </PageShell>
  );
}

/**
 * Says plainly that this page is mid-migration. It is here because the page
 * already shows real figures: without it, a reader has no way to tell that the
 * registers behind these panels are about to be rebuilt, and would reasonably
 * read "no deliverables" as "none exist" rather than "not migrated yet".
 */
function UnderConstruction() {
  return (
    <div
      role="note"
      className="mb-6 flex items-start gap-3 rounded-[var(--radius)] border border-[var(--border)] border-l-4 border-l-[var(--status-progress)] bg-[var(--surface)] p-4"
    >
      {/* --status-progress-text, not --status-progress: the fill tier is a
          background colour and fails contrast as a foreground. */}
      <HardHat className="mt-0.5 h-5 w-5 shrink-0 text-[var(--status-progress-text)]" aria-hidden />
      <div className="text-sm">
        <p className="font-medium text-[var(--text)]">Under construction</p>
        <p className="mt-1 text-[var(--text-muted)]">
          This page is replacing the per-project PM Dashboard. The figures below are live, but the
          registers behind them — deliverables, risks, blockers, change requests and CLINs — are
          being folded into the same work-item model as everything else, so what is shown here will
          grow. Nothing has been deleted: existing projects keep their PM Dashboard tab until the
          move is finished.
        </p>
      </div>
    </div>
  );
}

/**
 * Laid out in the PageShell box the page arrives in (see pageWidth), and shaped
 * like the content for each mode: the framed dashboard has only a title, a
 * toolbar and the frame, so its skeleton promises no picker and no panels.
 */
function PortfolioSkeleton({ embedded, view }: { embedded: boolean; view: PortfolioView }) {
  if (view === "projects" || view === "people") {
    return (
      <div className={pageShellBoxClassName(pageWidth(embedded))}>
        <div className="mb-5 flex items-start justify-between gap-4 md:mb-8">
          <div className="min-w-0">
            <Skeleton className="h-8 w-64" />
            <Skeleton className="mt-2 h-4 w-96" />
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <Skeleton className="h-8 w-72" />
            <Skeleton className="h-9 w-56" />
          </div>
        </div>
        {view === "projects" ? (
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {[0, 1, 2, 3, 4, 5].map((i) => (
              <Skeleton key={i} className="h-48 w-full rounded-[var(--radius)]" />
            ))}
          </div>
        ) : (
          <div className="flex flex-col gap-4">
            {[0, 1, 2, 3, 4, 5].map((i) => (
              <Skeleton key={i} className="h-12 w-full rounded-[var(--radius)]" />
            ))}
          </div>
        )}
      </div>
    );
  }
  if (view === "calendar") {
    return (
      <div className={pageShellBoxClassName(pageWidth(embedded))}>
        <div className="mb-5 flex items-start justify-between gap-4 md:mb-8">
          <div className="min-w-0">
            <Skeleton className="h-8 w-64" />
            <Skeleton className="mt-2 h-4 w-96" />
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <Skeleton className="h-8 w-44" />
            <Skeleton className="h-9 w-56" />
          </div>
        </div>
        <Skeleton className="h-[640px] w-full rounded-lg" />
      </div>
    );
  }
  if (embedded) {
    return (
      <div className={pageShellBoxClassName(pageWidth(true))}>
        <div className="mb-5 flex items-start justify-between gap-4 md:mb-8">
          <Skeleton className="h-8 w-64" />
          <Skeleton className="h-8 w-44" />
        </div>
        <div className="flex flex-col gap-3">
          <div className="flex justify-end gap-2">
            <Skeleton className="h-7 w-7" />
            <Skeleton className="h-7 w-32" />
          </div>
          {/* The frame's size, from embedded-dashboard.tsx. */}
          <Skeleton className="h-[calc(100dvh-13rem)] min-h-[32rem] w-full rounded-[var(--radius)]" />
        </div>
      </div>
    );
  }
  return (
    <div className={pageShellBoxClassName(pageWidth(false))}>
      <div className="mb-5 flex items-start justify-between gap-4 md:mb-8">
        <div className="min-w-0">
          <Skeleton className="h-8 w-64" />
          <Skeleton className="mt-2 h-4 w-96" />
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Skeleton className="h-8 w-44" />
          <Skeleton className="h-9 w-56" />
        </div>
      </div>
      <Skeleton className="mb-6 h-20 w-full rounded-[var(--radius)]" />
      <div className="grid gap-4 md:grid-cols-3">
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <Skeleton key={i} className="h-32 w-full rounded-[var(--radius)]" />
        ))}
      </div>
    </div>
  );
}
