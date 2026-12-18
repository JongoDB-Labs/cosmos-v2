"use client";

import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Users, Trash2, Plus, AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { SearchableSelect } from "@/components/ui/searchable-select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { jsonFetch, fetchErrorOf, FetchError } from "@/lib/query/json-fetcher";
import { orgQueryKey, useOrgQueryKey, useOrgSlug } from "@/lib/query/keys";
import { notifyError } from "@/lib/errors/notify";
import { allocationStatus, formatTotal, isValidPercent, type AllocationTotalOnly } from "@/lib/pm/allocation";

const ROLES = ["MANAGER", "LEAD", "MEMBER", "VIEWER"] as const;
type ProjectRole = (typeof ROLES)[number];

const ROLE_LABEL: Record<ProjectRole, string> = {
  MANAGER: "Manager — admin of this project",
  LEAD: "Lead",
  MEMBER: "Member",
  VIEWER: "Viewer",
};

interface ProjectMember {
  id: string;
  orgMemberId: string;
  role: ProjectRole;
  userId: string;
  displayName: string;
  email: string;
  avatarUrl: string | null;
}

interface OrgMember {
  id: string;
  role: string;
  user: { id: string; displayName: string; email: string; avatarUrl: string | null };
}

export function ProjectMembersManager({
  orgId,
  projectId,
  projectName,
  canManage,
  canManageRoster,
}: {
  orgId: string;
  projectId: string;
  projectName: string;
  /** May change roles and remove people (the page's long-standing check). */
  canManage: boolean;
  /** May add people: the PUT's own gate (`requireRosterManage`, PROJECT_MANAGE). */
  canManageRoster: boolean;
}) {
  const base = `/api/v1/orgs/${orgId}/projects/${projectId}/members`;
  const membersKey = useOrgQueryKey("project-members", projectId);
  const orgMembersKey = useOrgQueryKey("members", "all");

  const { data: members = [], refetch } = useQuery({
    queryKey: membersKey,
    queryFn: () => jsonFetch<ProjectMember[]>(base),
  });
  const { data: orgMembers = [] } = useQuery({
    queryKey: orgMembersKey,
    queryFn: () => jsonFetch<OrgMember[]>(`/api/v1/orgs/${orgId}/members`),
    enabled: canManageRoster,
  });

  const [addId, setAddId] = useState("");
  const [addRole, setAddRole] = useState<ProjectRole>("MEMBER");
  // Optional allocation % for the person being added (USMCPO-59).
  const [addPct, setAddPct] = useState("");
  const pctNumber = addPct.trim() === "" ? null : Number(addPct);
  const pctInvalid = pctNumber !== null && !isValidPercent(pctNumber);

  // Their current total across projects, for the over-100% warning. A warning
  // only: Add is never disabled by it. Never served from an earlier visit.
  const orgSlug = useOrgSlug();
  const qc = useQueryClient();
  const preview = useQuery({
    queryKey: useOrgQueryKey("allocation-preview", projectId, addId),
    queryFn: ({ signal }) =>
      jsonFetch<AllocationTotalOnly>(`${base}/allocation-preview?orgMemberId=${encodeURIComponent(addId)}`, { signal }),
    enabled: canManageRoster && !!addId,
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
  const previewShown = !!addId && preview.isFetchedAfterMount && !preview.isError && preview.data ? preview.data : null;
  const wouldBe = previewShown && pctNumber !== null && !pctInvalid ? previewShown.total + pctNumber : null;

  function invalidateAllocation() {
    for (const k of ["staffing", "staffing-allocation", "allocation-preview"]) {
      void qc.invalidateQueries({ queryKey: orgQueryKey(orgSlug, k) });
    }
  }
  const [busy, setBusy] = useState(false);
  const [pendingRemove, setPendingRemove] = useState<ProjectMember | null>(null);

  const inProject = new Set(members.map((m) => m.orgMemberId));
  const addable = orgMembers.filter((m) => !inProject.has(m.id));

  /**
   * Returns whether the write actually landed.
   *
   * It has to report that: this swallowed its own failure and returned void, so
   * `add()` could not tell a rejected write from a successful one and announced
   * "Member added to project." either way. A caller that cannot observe failure
   * will eventually claim success on one — see add() below.
   */
  async function setRole(
    orgMemberId: string,
    role: ProjectRole,
    allocationPercent?: number | null,
  ): Promise<{ created: boolean } | null> {
    setBusy(true);
    try {
      const res = await fetch(base, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          orgMemberId,
          role,
          ...(allocationPercent != null && { allocationPercent }),
        }),
      });
      const j = (await res.json().catch(() => ({}))) as { error?: string; created?: boolean; data?: { created?: boolean } };
      if (!res.ok) {
        throw new FetchError(res.status, j, j.error ?? "Couldn't update the role.");
      }
      await refetch();
      invalidateAllocation();
      // `success()` wraps the body in `{ data }`.
      return { created: (j.data ?? j).created === true };
    } catch (err) {
      notifyError(err, "Couldn't update the role.");
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function remove(orgMemberId: string) {
    setBusy(true);
    try {
      const res = await fetch(base, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ orgMemberId }),
      });
      if (!res.ok) throw await fetchErrorOf(res);
      await refetch();
      invalidateAllocation();
    } catch (err) {
      notifyError(err, "Couldn't remove the member.");
    } finally {
      setBusy(false);
    }
  }

  async function add() {
    if (!addId || pctInvalid) return;
    // Only confirm and clear when the write actually landed. Clearing on failure
    // discarded the user's selection as well as lying about the outcome, so a
    // failed add looked exactly like a successful one that had not refreshed.
    const result = await setRole(addId, addRole, pctNumber);
    if (!result) return;
    setAddId("");
    setAddRole("MEMBER");
    setAddPct("");
    if (pctNumber !== null && !result.created) {
      // Someone else added them first: the PUT kept their existing %.
      toast.info("Already on the project; % not changed — set it on Staffing.");
    } else {
      toast.success("Member added to project.");
    }
  }

  function initials(name: string) {
    return name.split(" ").map((n) => n[0]).join("").toUpperCase().slice(0, 2);
  }

  return (
    <div className="mx-auto max-w-3xl p-6">
      <div className="mb-1 flex items-center gap-2">
        <Users className="h-5 w-5 text-[var(--primary)]" />
        <h1 className="text-xl font-semibold">Members of {projectName}</h1>
      </div>
      {/* Each role now states what it actually does. The picker previously
          offered four levels while only Manager was enforced, so someone could
          set a colleague to Viewer and reasonably believe they could not edit. */}
      <p className="mb-6 text-sm text-muted-foreground">
        Project-scoped access, on top of a person&apos;s organisation permissions
        — a project role can narrow what someone may do here, never widen it.
        <span className="mt-2 block">
          <span className="font-medium">Manager</span> administers this project
          and its members, even without org-wide admin.{" "}
          <span className="font-medium">Lead</span> can also manage its boards.{" "}
          <span className="font-medium">Member</span> follows their organisation
          permissions.{" "}
          <span className="font-medium">Viewer</span> is read-only here whatever
          those permissions allow.
        </span>
        <span className="mt-2 block">
          Org admins and the owner keep access regardless.
        </span>
        {!canManage && " You have read-only access here."}
      </p>

      {canManageRoster && addable.length > 0 && (
        <div className="mb-5 flex flex-wrap items-end gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface)] p-3">
          <div className="min-w-[200px] flex-1">
            <SearchableSelect
              aria-label="Add member"
              className="w-full"
              placeholder="Add a team member…"
              searchPlaceholder="Search people…"
              emptyText="No matching people"
              value={addId}
              onValueChange={(v) => setAddId(v ?? "")}
              options={addable.map((m) => ({
                value: m.id,
                label: `${m.user.displayName} (${m.user.email})`,
              }))}
            />
          </div>
          <Select value={addRole} onValueChange={(v) => setAddRole((v as ProjectRole) ?? "MEMBER")}>
            <SelectTrigger className="w-40" aria-label="Role">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {ROLES.map((r) => (
                <SelectItem key={r} value={r}>{r[0] + r.slice(1).toLowerCase()}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          <div className="w-28">
            <label htmlFor="add-member-allocation" className="mb-1 block text-xs text-muted-foreground">
              Allocation %
            </label>
            <Input
              id="add-member-allocation"
              type="number"
              inputMode="numeric"
              min={0}
              max={100}
              step={1}
              placeholder="Optional"
              value={addPct}
              aria-invalid={pctInvalid || undefined}
              aria-describedby="add-member-allocation-note"
              onChange={(e) => setAddPct(e.target.value)}
            />
          </div>
          <Button onClick={add} disabled={!addId || busy || pctInvalid}>
            <Plus className="h-4 w-4" /> Add
          </Button>
          <div id="add-member-allocation-note" className="basis-full text-xs" aria-live="polite">
            {pctInvalid ? (
              <span className="text-destructive">Enter a whole number from 0 to 100.</span>
            ) : previewShown ? (
              <AllocationPreviewLine current={previewShown} wouldBe={wouldBe} />
            ) : null}
          </div>
        </div>
      )}

      <div className="divide-y divide-[var(--border)] rounded-lg border border-[var(--border)]">
        {members.length === 0 ? (
          <p className="p-4 text-sm text-muted-foreground">No project members yet.</p>
        ) : (
          members.map((m) => (
            <div key={m.id} className="flex items-center gap-3 p-3">
              <Avatar className="h-8 w-8">
                <AvatarImage src={m.avatarUrl ?? undefined} />
                <AvatarFallback className="text-xs">{initials(m.displayName)}</AvatarFallback>
              </Avatar>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">{m.displayName}</p>
                <p className="truncate text-xs text-muted-foreground">{m.email}</p>
              </div>
              {canManage ? (
                <>
                  <Select value={m.role} onValueChange={(v) => v && setRole(m.orgMemberId, v as ProjectRole)}>
                    <SelectTrigger className="w-36" aria-label={`Role for ${m.displayName}`}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {ROLES.map((r) => (
                        <SelectItem key={r} value={r} title={ROLE_LABEL[r]}>
                          {r[0] + r.slice(1).toLowerCase()}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`Remove ${m.displayName}`}
                    disabled={busy}
                    onClick={() => setPendingRemove(m)}
                  >
                    <Trash2 className="h-4 w-4 text-destructive" />
                  </Button>
                </>
              ) : (
                <span className="text-xs font-medium text-muted-foreground">
                  {m.role[0] + m.role.slice(1).toLowerCase()}
                </span>
              )}
            </div>
          ))
        )}
      </div>

      <Dialog
        open={pendingRemove !== null}
        onOpenChange={(o) => {
          if (!o && !busy) setPendingRemove(null);
        }}
      >
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>Remove from project?</DialogTitle>
            <DialogDescription>
              This removes <strong>{pendingRemove?.displayName}</strong> from{" "}
              {projectName}. They keep their org membership but lose access to
              this project.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="ghost"
              onClick={() => setPendingRemove(null)}
              disabled={busy}
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              disabled={busy}
              onClick={async () => {
                if (!pendingRemove) return;
                await remove(pendingRemove.orgMemberId);
                setPendingRemove(null);
              }}
            >
              {busy ? "Removing…" : "Remove"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** The Add row's warning: their total now, and with the typed % added. */
function AllocationPreviewLine({ current, wouldBe }: { current: AllocationTotalOnly; wouldBe: number | null }) {
  if (wouldBe !== null) {
    const over = allocationStatus(wouldBe) === "over";
    return (
      <span
        className="inline-flex items-center gap-1 font-medium"
        style={over ? { color: "var(--danger, #dc2626)" } : undefined}
      >
        {over && <AlertTriangle className="h-3.5 w-3.5" aria-label="Over 100%" role="img" />}
        Would be {wouldBe}% across projects
      </span>
    );
  }
  const over = current.anySet && allocationStatus(current.total) === "over";
  return (
    <span
      className="inline-flex items-center gap-1 text-muted-foreground"
      style={over ? { color: "var(--danger, #dc2626)" } : undefined}
    >
      {over && <AlertTriangle className="h-3.5 w-3.5" aria-label="Over 100%" role="img" />}
      Currently {formatTotal(current.total, current.anySet)} across projects
    </span>
  );
}
