"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { notifyError } from "@/lib/errors/notify";
import { fetchErrorOf } from "@/lib/query/json-fetcher";
import { ALL_TEAMS } from "@/lib/teams/ceremony-team-scope";
import {
  EMPTY_TEAM_LAYOUT_PREFS,
  effectiveTeam,
  type EffectiveTeam,
  type TeamLayoutPrefs,
} from "@/lib/projects/team-layout";

/** A tab-prefs patch: only the keys this write changes. */
export type TabPrefsPatch = Partial<{
  teamId: string | null;
  standup: boolean;
  layoutHiddenIds: string[];
  layoutMoreOrder: string[];
}>;

export interface TeamLayoutValue {
  teamLayout: boolean;
  projectId: string;
  orgId: string;
  teams: { id: string; name: string }[];
  /** null = All teams. */
  headerTeamId: string | null;
  /** Sets the header team now and saves it (one PUT in the queue). Reverts if the save fails. */
  setHeaderTeam: (id: string | null) => Promise<void>;
  standup: boolean;
  /** Sets state only; the caller saves with `writeTabPrefs({ standup })`. */
  setStandup: (on: boolean) => void;
  layoutHiddenIds: string[];
  layoutMoreOrder: string[];
  /** Sets state only; the caller saves the one changed key with `writeTabPrefs`. */
  setMoreLayout: (hidden: string[], order: string[]) => void;
  /** One PUT at a time; resolves after its own PUT ends (success or failure). */
  writeTabPrefs: (patch: TabPrefsPatch) => Promise<void>;
}

const noop = () => {};
const resolved = () => Promise.resolve();

/** What every reader sees with no provider (e.g. the org Issues page), or with the switch off. */
const OFF: Omit<TeamLayoutValue, "projectId" | "orgId"> = {
  teamLayout: false,
  teams: [],
  headerTeamId: null,
  setHeaderTeam: resolved,
  standup: false,
  setStandup: noop,
  layoutHiddenIds: [],
  layoutMoreOrder: [],
  setMoreLayout: noop,
  writeTabPrefs: resolved,
};

const TeamLayoutContext = createContext<TeamLayoutValue>({ ...OFF, projectId: "", orgId: "" });

export function useTeamLayout(): TeamLayoutValue {
  return useContext(TeamLayoutContext);
}

/** The board a view renders, for the team step. Set by the board renderer. */
export interface LayoutBoardValue {
  boardType: string | null;
  boardTeamId: string | null;
}

export const LayoutBoardContext = createContext<LayoutBoardValue>({ boardType: null, boardTeamId: null });

/** Whether the team step is on for the view this is called in, and its team. */
export function useEffectiveTeam(): EffectiveTeam {
  const { teamLayout, headerTeamId } = useTeamLayout();
  const { boardType, boardTeamId } = useContext(LayoutBoardContext);
  return useMemo(
    () => effectiveTeam({ teamLayout, boardType, boardTeamId, headerTeamId }),
    [teamLayout, boardType, boardTeamId, headerTeamId],
  );
}

interface EditState {
  headerTeamId: string | null;
  standup: boolean;
  layoutHiddenIds: string[];
  layoutMoreOrder: string[];
  /** "Changed this session": a refresh does not overwrite a flagged value. One flag per value. */
  dirty: { team: boolean; standup: boolean; moreHidden: boolean; moreOrder: boolean };
  /** The props this state was last synced from. */
  syncedFrom: string;
}

/** The two More keys: each saved, tracked and reverted on its own. */
type MoreKey = "layoutHiddenIds" | "layoutMoreOrder";
const MORE_KEYS: readonly MoreKey[] = ["layoutHiddenIds", "layoutMoreOrder"];
const FLAG = { layoutHiddenIds: "moreHidden", layoutMoreOrder: "moreOrder" } as const;

const sameList = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/** One tab-prefs PUT in the queue. Its patch may still change while it waits (team writes collapse). */
interface QueuedWrite {
  patch: TabPrefsPatch;
  started: boolean;
  /** The `setHeaderTeam` call whose team this write carries (0: none). */
  owner: number;
  result: Promise<boolean>;
}

/**
 * `keepalive` bodies in flight are capped at 64 KiB per page (Fetch standard).
 * Above this, the page-leave flush drops the More lists; `teamId` and
 * `standup` always fit.
 */
const FLUSH_MAX_BYTES = 60_000;

function syncKey(prefs: TeamLayoutPrefs, teams: { id: string }[]): string {
  return JSON.stringify([prefs, teams.map((t) => t.id)]);
}

function seed(prefs: TeamLayoutPrefs, key: string): EditState {
  return {
    headerTeamId: prefs.teamId,
    standup: prefs.standup,
    layoutHiddenIds: prefs.layoutHiddenIds,
    layoutMoreOrder: prefs.layoutMoreOrder,
    dirty: { team: false, standup: false, moreHidden: false, moreOrder: false },
    syncedFrom: key,
  };
}

/** New props: every value not changed this session follows them; a changed one keeps the user's choice. */
function resync(s: EditState, prefs: TeamLayoutPrefs, teams: { id: string }[], key: string): EditState {
  // A chosen team that left the project is dropped. null (explicit All teams) never is.
  const teamGone = s.dirty.team && s.headerTeamId !== null && !teams.some((t) => t.id === s.headerTeamId);
  const keepTeam = s.dirty.team && !teamGone;
  return {
    headerTeamId: keepTeam ? s.headerTeamId : prefs.teamId,
    standup: s.dirty.standup ? s.standup : prefs.standup,
    layoutHiddenIds: s.dirty.moreHidden ? s.layoutHiddenIds : prefs.layoutHiddenIds,
    layoutMoreOrder: s.dirty.moreOrder ? s.layoutMoreOrder : prefs.layoutMoreOrder,
    dirty: { ...s.dirty, team: keepTeam },
    syncedFrom: key,
  };
}

export interface TeamLayoutProviderProps {
  teamLayout: boolean;
  orgId: string;
  projectId: string;
  teams: { id: string; name: string }[];
  initialPrefs: TeamLayoutPrefs;
  children: ReactNode;
}

/**
 * Team layout state for one project (USMCPO-58). The project layout wraps the
 * page in it whether the switch is on or off, at the same tree position, so
 * turning the switch on or off never remounts the page.
 *
 * `teamLayout`, `teams`, `projectId` and `orgId` are read from props on every
 * render. The four user-edited values are state seeded from `initialPrefs`.
 *
 * Saves go one PUT at a time (the route reads, merges and writes the whole
 * prefs row, so two at once can undo each other's keys). A team write still
 * waiting takes the newer team instead of queueing another PUT, and on page
 * leave the waiting values are sent in one `keepalive` PUT, so a quick reload
 * or close does not drop the choice.
 */
export function TeamLayoutProvider({
  teamLayout,
  orgId,
  projectId,
  teams,
  initialPrefs = EMPTY_TEAM_LAYOUT_PREFS,
  children,
}: TeamLayoutProviderProps) {
  const key = syncKey(initialPrefs, teams);
  const [state, setState] = useState<EditState>(() => seed(initialPrefs, key));
  // A refresh (router.refresh()) brings new props: re-sync during render.
  if (state.syncedFrom !== key) setState(resync(state, initialPrefs, teams, key));

  // The write queue and what the server last accepted. Only touched in
  // callbacks and effects, never during render.
  const chain = useRef<Promise<unknown>>(Promise.resolve());
  /** Writes running or waiting, in queue order. */
  const queued = useRef<QueuedWrite[]>([]);
  /** The team write a newer team may still replace (not started, not flushed). */
  const waitingTeam = useRef<QueuedWrite | null>(null);
  const lastFlushedBody = useRef<string | null>(null);
  const lastSavedTeamId = useRef<string | null>(initialPrefs.teamId);
  /** Team writes that will be sent (running or waiting), not calls. */
  const teamWritesInFlight = useRef(0);
  const teamChoice = useRef(0);
  /** Per More key: latest write number, writes running or waiting, last value the server accepted. */
  const more = useRef<Record<MoreKey, { latest: number; inFlight: number; saved: string[] }>>({
    layoutHiddenIds: { latest: 0, inFlight: 0, saved: initialPrefs.layoutHiddenIds },
    layoutMoreOrder: { latest: 0, inFlight: 0, saved: initialPrefs.layoutMoreOrder },
  });
  /** The committed flags, for the sync effect below (declared first, so it runs first). */
  const dirtyNow = useRef(state.dirty);
  useEffect(() => {
    dirtyNow.current = state.dirty;
  });

  // Re-seed the last saved team from the server while no team write is queued
  // or running, so after an off-to-on refresh it holds the team the server
  // resolved, not the off-state null.
  const serverTeamId = initialPrefs.teamId;
  useEffect(() => {
    if (teamWritesInFlight.current === 0) lastSavedTeamId.current = serverTeamId;
  }, [key, serverTeamId]);

  // The same for each More key, per key: re-seed its last saved value only
  // while none of its writes runs and it is not changed this session (so a
  // late refresh with an old value cannot overwrite what this session saved).
  // A changed key whose writes are done and whose server value now equals
  // what was saved has its flag cleared: the server has caught up.
  const serverHidden = JSON.stringify(initialPrefs.layoutHiddenIds);
  const serverOrder = JSON.stringify(initialPrefs.layoutMoreOrder);
  useEffect(() => {
    const server: Record<MoreKey, string[]> = {
      layoutHiddenIds: JSON.parse(serverHidden) as string[],
      layoutMoreOrder: JSON.parse(serverOrder) as string[],
    };
    const caughtUp: MoreKey[] = [];
    for (const k of MORE_KEYS) {
      const t = more.current[k];
      if (t.inFlight !== 0) continue;
      if (!dirtyNow.current[FLAG[k]]) t.saved = server[k];
      else if (sameList(server[k], t.saved)) caughtUp.push(k);
    }
    if (caughtUp.length === 0) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the write tracking lives in refs, which may not be read during render (§16 fixes 2-3); runs only when the server has caught up
    setState((s) => {
      const dirty = { ...s.dirty };
      for (const k of caughtUp) dirty[FLAG[k]] = false;
      return { ...s, dirty };
    });
  }, [key, serverHidden, serverOrder]);

  const target = `/api/v1/orgs/${orgId}/projects/${projectId}/tab-prefs`;

  /** Queue one PUT; its `result` resolves true on success. */
  const enqueue = useCallback(
    (patch: TabPrefsPatch, owner = 0): QueuedWrite => {
      const write = { patch: { ...patch }, started: false, owner } as QueuedWrite;
      const isTeam = patch.teamId !== undefined;
      if (isTeam) teamWritesInFlight.current += 1;
      // A new write after a flush may carry a value the flush already sent
      // (C flushed, then D, then C again): the next flush must not skip it.
      lastFlushedBody.current = null;
      queued.current.push(write);
      write.result = chain.current.then(async () => {
        write.started = true;
        try {
          const res = await fetch(target, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(write.patch),
          });
          if (!res.ok) throw await fetchErrorOf(res);
          return true;
        } catch (err) {
          notifyError(err, "Couldn't save your view.");
          return false;
        } finally {
          queued.current = queued.current.filter((w) => w !== write);
          if (isTeam) teamWritesInFlight.current -= 1;
        }
      });
      chain.current = write.result;
      return write;
    },
    [target],
  );

  const writeTabPrefs = useCallback(
    async (patch: TabPrefsPatch) => {
      // Per More key: this write's number, so a failure only reverts when no
      // later write of that key was made (that write decides).
      const mine = MORE_KEYS.flatMap((k) => {
        const sent = patch[k];
        if (sent === undefined) return [];
        const t = more.current[k];
        t.inFlight += 1;
        return [{ k, n: ++t.latest, sent }];
      });
      const ok = await enqueue(patch).result;
      for (const { k, n, sent } of mine) {
        const t = more.current[k];
        t.inFlight -= 1;
        if (ok) {
          t.saved = sent;
        } else if (n === t.latest) {
          const back = t.saved;
          setState((s) => ({ ...s, [k]: back, dirty: { ...s.dirty, [FLAG[k]]: false } }));
        }
      }
    },
    [enqueue],
  );

  const setHeaderTeam = useCallback(
    async (id: string | null) => {
      const choice = ++teamChoice.current;
      setState((s) => ({ ...s, headerTeamId: id, dirty: { ...s.dirty, team: true } }));
      // A team write still waiting takes this team: no second PUT. Its caller
      // then resolves with the result of the write that carried its value away.
      let write = waitingTeam.current;
      if (write && !write.started) {
        write.patch.teamId = id ?? ALL_TEAMS;
        write.owner = choice;
        lastFlushedBody.current = null;
      } else {
        write = enqueue({ teamId: id ?? ALL_TEAMS }, choice);
        waitingTeam.current = write;
      }
      const ok = await write.result;
      if (ok) {
        // Only the call whose value was sent knows what the server holds.
        if (write.owner === choice) lastSavedTeamId.current = id;
      } else if (choice === teamChoice.current) {
        // No later choice: go back to what the server holds, so the header never
        // keeps a team the server-side redirects do not know.
        const back = lastSavedTeamId.current;
        setState((s) => ({ ...s, headerTeamId: back, dirty: { ...s.dirty, team: false } }));
      }
    },
    [enqueue],
  );

  // Page leave: a write still waiting in the queue has not started, so a
  // reload or close would drop it. Send the latest value of every key still
  // running or waiting in one keepalive PUT. It joins the queue's order, so a
  // write made after it (the tab came back) starts only once it settles.
  const flushOnLeave = useCallback(() => {
    if (queued.current.length === 0) return;
    const pending: TabPrefsPatch = Object.assign({}, ...queued.current.map((w) => w.patch));
    let body = JSON.stringify(pending);
    if (new TextEncoder().encode(body).length > FLUSH_MAX_BYTES) {
      delete pending.layoutHiddenIds;
      delete pending.layoutMoreOrder;
      body = JSON.stringify(pending);
    }
    if (Object.keys(pending).length === 0 || body === lastFlushedBody.current) return;
    lastFlushedBody.current = body;
    // A newer team must not ride a write queued before the flush: it would
    // land before the flush and be undone by it.
    waitingTeam.current = null;
    const sent = fetch(target, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body,
      keepalive: true,
    }).catch(() => undefined); // No toast on a page being left.
    chain.current = Promise.allSettled([chain.current, sent]);
  }, [target]);

  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === "hidden") flushOnLeave();
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", flushOnLeave);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", flushOnLeave);
    };
  }, [flushOnLeave]);

  const setStandup = useCallback((on: boolean) => {
    setState((s) => ({ ...s, standup: on, dirty: { ...s.dirty, standup: true } }));
  }, []);

  const setMoreLayout = useCallback((hidden: string[], order: string[]) => {
    // Only the flag of the value that changed: the other list keeps following refreshes.
    setState((s) => ({
      ...s,
      layoutHiddenIds: hidden,
      layoutMoreOrder: order,
      dirty: {
        ...s.dirty,
        moreHidden: s.dirty.moreHidden || !sameList(hidden, s.layoutHiddenIds),
        moreOrder: s.dirty.moreOrder || !sameList(order, s.layoutMoreOrder),
      },
    }));
  }, []);

  const value = useMemo<TeamLayoutValue>(() => {
    // Switch off (including off in this session): the defaults, whatever the state holds.
    if (!teamLayout) return { ...OFF, projectId, orgId };
    return {
      teamLayout: true,
      projectId,
      orgId,
      teams,
      headerTeamId: state.headerTeamId,
      setHeaderTeam,
      standup: state.standup,
      setStandup,
      layoutHiddenIds: state.layoutHiddenIds,
      layoutMoreOrder: state.layoutMoreOrder,
      setMoreLayout,
      writeTabPrefs,
    };
  }, [teamLayout, projectId, orgId, teams, state, setHeaderTeam, setStandup, setMoreLayout, writeTabPrefs]);

  return <TeamLayoutContext.Provider value={value}>{children}</TeamLayoutContext.Provider>;
}

/** Sets the board a view renders, for `useEffectiveTeam`. */
export function LayoutBoardProvider({
  boardType,
  boardTeamId,
  children,
}: LayoutBoardValue & { children: ReactNode }) {
  const value = useMemo(() => ({ boardType, boardTeamId }), [boardType, boardTeamId]);
  return <LayoutBoardContext.Provider value={value}>{children}</LayoutBoardContext.Provider>;
}
