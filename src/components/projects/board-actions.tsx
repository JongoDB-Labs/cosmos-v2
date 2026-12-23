"use client";

import { useState, type ComponentProps, type ReactNode } from "react";
import { usePathname, useRouter } from "next/navigation";
import { LayoutDashboard, Pencil, Trash2 } from "lucide-react";
import { toast } from "sonner";
import type { ActionMenuItem } from "@/components/ui/action-menu";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { rendersSavedWidgets } from "@/lib/boards/board-types";
import { notifyError } from "@/lib/errors/notify";
import { fetchErrorOf } from "@/lib/query/json-fetcher";

/** A board as a strip's menu needs it. */
export interface ActionBoard {
  id: string;
  name: string;
  type: string;
  slug: string | null;
}

export interface BoardActionGates {
  /** Board managers of this project (computed on the server, `boardManageFlags`). */
  canManageBoards: boolean;
  /** Boards this person made and may still change. */
  ownedBoardIds: string[];
}

export interface BoardActionItems {
  /** Rename board, Edit layout: <name>, Edit my layout: <name>, in that order. */
  edit: ActionMenuItem[];
  /** Delete board. */
  destructive: ActionMenuItem[];
}

/**
 * A board's own actions (rename, edit layout, edit my layout, delete) with
 * their dialogs, shared by the old tab strip and the Team layout header, so
 * both offer the same items under the same gates and send the same requests.
 */
export function useBoardActions({
  orgId,
  projectId,
  base,
  onDeletedCurrent,
  finalFocus,
}: {
  orgId: string;
  projectId: string;
  /** `/${orgSlug}/projects/${projectKey}` */
  base: string;
  /** Called when the deleted board is the page being viewed. */
  onDeletedCurrent: (board: ActionBoard) => void;
  /** Where focus goes when Rename or Delete closes (base-ui's `finalFocus`).
   *  Left out, base-ui's default applies, as for the old strip. */
  finalFocus?: ComponentProps<typeof DialogContent>["finalFocus"];
}): { itemsFor: (board: ActionBoard, gates: BoardActionGates) => BoardActionItems; dialogs: ReactNode } {
  const pathname = usePathname();
  const router = useRouter();
  const [boardToDelete, setBoardToDelete] = useState<ActionBoard | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [boardToRename, setBoardToRename] = useState<ActionBoard | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [renaming, setRenaming] = useState(false);

  function itemsFor(board: ActionBoard, { canManageBoards, ownedBoardIds }: BoardActionGates): BoardActionItems {
    // Managing THIS board: the project's board managers, or the person who
    // made it. Everything below that changes the shared board row asks this.
    const mayChangeBoard = canManageBoards || ownedBoardIds.includes(board.id);
    const edit: ActionMenuItem[] = [];
    const destructive: ActionMenuItem[] = [];
    if (mayChangeBoard) {
      edit.push({
        label: "Rename board",
        icon: Pencil,
        onClick: () => {
          setRenameValue(board.name);
          setBoardToRename(board);
        },
      });
      // The widget builder's only way in: the same flag Rename/Delete use, only
      // for types that draw `config.widgets`, and by id (the builder link does
      // not depend on slug resolution).
      if (rendersSavedWidgets(board.type)) {
        edit.push({
          // Names the board, so the row's accessible name identifies the target
          // on its own (WCAG 2.5.3).
          label: `Edit layout: ${board.name}`,
          icon: LayoutDashboard,
          onClick: () => router.push(`${base}/boards/${board.id}/builder`),
        });
      }
    }
    // Everyone who can see a dashboard may arrange it for THEMSELVES (saved to
    // their own row), so it needs no board-management right at all.
    if (rendersSavedWidgets(board.type)) {
      edit.push({
        label: `Edit my layout: ${board.name}`,
        icon: LayoutDashboard,
        onClick: () => router.push(`${base}/boards/${board.id}/builder?view=mine`),
      });
    }
    if (mayChangeBoard) {
      destructive.push({
        label: "Delete board",
        icon: Trash2,
        variant: "destructive" as const,
        onClick: () => setBoardToDelete(board),
      });
    }
    return { edit, destructive };
  }

  // Board → PUT board.name (SHARED: it is the board row, managers only).
  async function handleRename() {
    const board = boardToRename;
    if (!board) return;
    const name = renameValue.trim();
    if (!name || name === board.name) {
      setBoardToRename(null);
      return;
    }
    setRenaming(true);
    try {
      const res = await fetch(`/api/v1/orgs/${orgId}/projects/${projectId}/boards/${board.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      });
      if (!res.ok) throw await fetchErrorOf(res);
      toast.success(`Renamed to "${name}".`);
      setBoardToRename(null);
      router.refresh();
    } catch (err) {
      notifyError(err, "Couldn't rename the tab.");
    } finally {
      setRenaming(false);
    }
  }

  async function handleDeleteBoard() {
    const board = boardToDelete;
    if (!board) return;
    setDeleting(true);
    try {
      const res = await fetch(`/api/v1/orgs/${orgId}/projects/${projectId}/boards/${board.id}`, {
        method: "DELETE",
      });
      if (!res.ok) throw await fetchErrorOf(res);
      toast.success(`Deleted "${board.name}".`);
      setBoardToDelete(null);
      // If we just deleted the board we're viewing, the caller moves us on;
      // otherwise just refresh the tab list. The current URL may be the slug
      // (canonical) or a legacy id link: match either.
      const boards = `${base}/boards`;
      if (pathname === `${boards}/${board.slug ?? board.id}` || pathname === `${boards}/${board.id}`) {
        onDeletedCurrent(board);
      }
      router.refresh();
    } catch (err) {
      notifyError(err, "Couldn't delete the board.");
    } finally {
      setDeleting(false);
    }
  }

  const dialogs = (
    <>
      <Dialog
        open={boardToDelete !== null}
        onOpenChange={(o) => {
          if (!o) setBoardToDelete(null);
        }}
      >
        <DialogContent finalFocus={finalFocus}>
          <DialogHeader>
            <DialogTitle>Delete board?</DialogTitle>
            <DialogDescription>
              This deletes the board{" "}
              {boardToDelete ? `"${boardToDelete.name}"` : ""} and its column
              configuration. Work items are kept — they just stop showing on this
              board. This cannot be undone.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setBoardToDelete(null)} disabled={deleting}>
              Cancel
            </Button>
            <Button variant="destructive" onClick={handleDeleteBoard} disabled={deleting}>
              {deleting ? "Deleting…" : "Delete board"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={boardToRename !== null}
        onOpenChange={(o) => {
          if (!o) setBoardToRename(null);
        }}
      >
        <DialogContent finalFocus={finalFocus}>
          <DialogHeader>
            <DialogTitle>Rename board</DialogTitle>
            <DialogDescription>Give this board a new name.</DialogDescription>
          </DialogHeader>
          <Input
            value={renameValue}
            onChange={(e) => setRenameValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void handleRename();
            }}
            placeholder="Board name"
            maxLength={100}
            autoFocus
          />
          <DialogFooter>
            <Button variant="outline" onClick={() => setBoardToRename(null)} disabled={renaming}>
              Cancel
            </Button>
            <Button onClick={handleRename} disabled={renaming || !renameValue.trim()}>
              {renaming ? "Saving…" : "Save"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );

  return { itemsFor, dialogs };
}
