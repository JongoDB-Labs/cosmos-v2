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
  /** "Changed this session": a refresh does not overwrite a flagged value. */
  dirty: { team: boolean; standup: boolean; more: boolean };
  /** The props this state was last synced from. */
  syncedFrom: string;
}

function syncKey(prefs: TeamLayoutPrefs, teams: { id: string }[]): string {
  return JSON.stringify([prefs, teams.map((t) => t.id)]);
}

function seed(prefs: TeamLayoutPrefs, key: string): EditState {
  return {
    headerTeamId: prefs.teamId,
    standup: prefs.standup,
    layoutHiddenIds: prefs.layoutHiddenIds,
    layoutMoreOrder: prefs.layoutMoreOrder,
    dirty: { team: false, standup: false, more: false },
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
    layoutHiddenIds: s.dirty.more ? s.layoutHiddenIds : prefs.layoutHiddenIds,
    layoutMoreOrder: s.dirty.more ? s.layoutMoreOrder : prefs.layoutMoreOrder,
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

  // The write queue and the last team the server accepted. Only touched in
  // callbacks and effects, never during render.
  const chain = useRef<Promise<unknown>>(Promise.resolve());
  const lastSavedTeamId = useRef<string | null>(initialPrefs.teamId);
  const teamWritesInFlight = useRef(0);
  const teamChoice = useRef(0);

  // Re-seed the last saved team from the server while no team write is queued
  // or running, so after an off-to-on refresh it holds the team the server
  // resolved, not the off-state null.
  const serverTeamId = initialPrefs.teamId;
  useEffect(() => {
    if (teamWritesInFlight.current === 0) lastSavedTeamId.current = serverTeamId;
  }, [key, serverTeamId]);

  /** Queue one PUT; resolves true on success. */
  const enqueue = useCallback(
    (patch: TabPrefsPatch): Promise<boolean> => {
    const target = `/api/v1/orgs/${orgId}/projects/${projectId}/tab-prefs`;
    const run = chain.current.then(async () => {
      try {
        const res = await fetch(target, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(patch),
        });
        if (!res.ok) throw await fetchErrorOf(res);
        return true;
      } catch (err) {
        notifyError(err, "Couldn't save your view.");
        return false;
      }
    });
    chain.current = run;
    return run;
    },
    [orgId, projectId],
  );

  const writeTabPrefs = useCallback((patch: TabPrefsPatch) => enqueue(patch).then(() => undefined), [enqueue]);

  const setHeaderTeam = useCallback(
    async (id: string | null) => {
      const choice = ++teamChoice.current;
      setState((s) => ({ ...s, headerTeamId: id, dirty: { ...s.dirty, team: true } }));
      teamWritesInFlight.current += 1;
      const ok = await enqueue({ teamId: id ?? ALL_TEAMS });
      teamWritesInFlight.current -= 1;
      if (ok) {
        lastSavedTeamId.current = id;
      } else if (choice === teamChoice.current) {
        // No later choice: go back to what the server holds, so the header never
        // keeps a team the server-side redirects do not know.
        const back = lastSavedTeamId.current;
        setState((s) => ({ ...s, headerTeamId: back, dirty: { ...s.dirty, team: false } }));
      }
    },
    [enqueue],
  );

  const setStandup = useCallback((on: boolean) => {
    setState((s) => ({ ...s, standup: on, dirty: { ...s.dirty, standup: true } }));
  }, []);

  const setMoreLayout = useCallback((hidden: string[], order: string[]) => {
    setState((s) => ({ ...s, layoutHiddenIds: hidden, layoutMoreOrder: order, dirty: { ...s.dirty, more: true } }));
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
