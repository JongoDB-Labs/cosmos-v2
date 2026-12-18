// @vitest-environment jsdom
import { useEffect } from "react";
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, cleanup } from "@testing-library/react";
import { BoardType } from "@prisma/client";

const mounted = vi.hoisted(() => [] as string[]);
vi.mock("@/components/boards/shared/board-ids-live-refresh", () => ({
  BoardIdsLiveRefresh: function Refresh({ orgId, projectId }: { orgId: string; projectId: string }) {
    useEffect(() => void mounted.push(`refresh ${orgId} ${projectId}`), [orgId, projectId]);
    return null;
  },
}));

import { BOARD_VIEWS, BoardRenderer } from "./board-renderer";

/**
 * The renderer used to `switch` on the board type with `default:` returning the
 * Kanban board. A type added to the enum but not to the switch therefore did not
 * fail — it rendered the WRONG board, silently, and looked like a working
 * feature. This test and the total Record that replaced the switch exist to make
 * that omission impossible.
 */

describe("board view map", () => {
  it("renders a view for every board type, so none can fall through to Kanban", () => {
    for (const t of Object.values(BoardType)) {
      expect(BOARD_VIEWS[t], `no view registered for ${t}`).toBeTypeOf(
        "function"
      );
    }
  });

  it("has no entry that is not a board type", () => {
    // A stray key means a view nothing can ever route to.
    expect(Object.keys(BOARD_VIEWS).sort()).toEqual(
      Object.values(BoardType).sort()
    );
  });
});

describe("live refresh of server-settled filters (USMCPO-78)", () => {
  const table = BOARD_VIEWS.TABLE;
  afterEach(() => {
    BOARD_VIEWS.TABLE = table;
    cleanup();
  });

  it("mounts once for the board's project, before the view, so it marks old answers first", () => {
    function View() {
      useEffect(() => void mounted.push("view"), []);
      return null;
    }
    BOARD_VIEWS.TABLE = function renderView() {
      return <View />;
    };
    render(<BoardRenderer boardType="TABLE" orgId="o1" projectId="p1" projectKey="ENG" boardId="b1" />);
    expect(mounted).toEqual(["refresh o1 p1", "view"]);
  });
});
