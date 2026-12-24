"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { LayoutGrid, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { useTeamLayout } from "@/components/projects/team-layout-context";
import { notifyError } from "@/lib/errors/notify";
import { fetchErrorOf } from "@/lib/query/json-fetcher";
import { boardHref, SLOT_LABEL, slotBoard, type LayoutBoard, type SlotKey } from "@/lib/projects/team-layout";

export interface SlotEmptyStateProps {
  base: string;
  orgId: string;
  projectId: string;
  slot: SlotKey;
  /** The board type this slot opens. */
  type: string;
  canCreate: boolean;
}

/** What each tab is for, shown when it has no board yet (USMCPO-98). */
const SLOT_BLURB: Record<SlotKey, string> = {
  backlog: "Everything the team might work on, in priority order.",
  sprint: "The work in the current sprint, by status.",
  planning: "Pull work from the backlog into the next sprint and check it fits the team.",
  review: "Look back on the sprint: what got done, what didn't, and what to change.",
  dashboard: "Charts of the sprint's progress and the team's workload.",
};

/** A Team layout slot with no board the viewer can see, and (with the right) a Create button. */
export function SlotEmptyState({ base, orgId, projectId, slot, type, canCreate }: SlotEmptyStateProps) {
  const router = useRouter();
  const { headerTeamId } = useTeamLayout();
  const [busy, setBusy] = useState(false);
  const label = SLOT_LABEL[slot];

  async function create() {
    setBusy(true);
    try {
      const boardsUrl = `/api/v1/orgs/${orgId}/projects/${projectId}/boards`;
      // Someone may have made one since this page loaded: open it instead.
      const listRes = await fetch(boardsUrl);
      if (!listRes.ok) throw await fetchErrorOf(listRes);
      const list = ((await listRes.json()) as LayoutBoard[]).map((b) => ({
        id: b.id,
        name: b.name,
        type: b.type,
        slug: b.slug ?? null,
        teamId: b.teamId ?? null,
        sortOrder: b.sortOrder ?? 0,
      }));
      const existing = slotBoard(list, slot, headerTeamId);
      if (existing) {
        router.push(boardHref(base, existing));
      } else {
        // A shared board: the create schema takes no team.
        const res = await fetch(boardsUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: label, type }),
        });
        if (!res.ok) throw await fetchErrorOf(res);
        const board = (await res.json()) as { id: string; slug: string | null };
        router.push(boardHref(base, board));
      }
      // So the header includes the board.
      router.refresh();
    } catch (err) {
      notifyError(err, "Couldn't create the board.");
      setBusy(false);
    }
  }

  return (
    <EmptyState
      icon={LayoutGrid}
      title={label}
      description={`${SLOT_BLURB[slot]} No board you can see for this tab.`}
      action={
        canCreate ? (
          <Button onClick={create} disabled={busy}>
            <Plus className="h-4 w-4" /> Set up {label}
          </Button>
        ) : undefined
      }
    />
  );
}
