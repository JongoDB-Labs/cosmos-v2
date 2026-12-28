import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect } from "vitest";

/**
 * USMCPO-109 B1: on a Team layout board `<main>` drops its bottom room for the
 * floating Claude button, so each view's own scroll box must carry it
 * (globals.css, `main[data-team-board] .board-end-room` / `.board-end-pad`).
 * A view that loses its class would leave its last card or row under the
 * button with no way to scroll it clear. This pins which box carries it.
 */
const root = join(__dirname, "..", "..");
const src = (p: string) => readFileSync(join(root, p), "utf8");
const line = (file: string, marker: string) => {
  const hit = src(file).split("\n").find((l) => l.includes(marker));
  if (!hit) throw new Error(`${file}: no line with ${marker}`);
  return hit;
};

const ROOM: [string, string, "board-end-room" | "board-end-pad"][] = [
  ["components/boards/kanban/kanban-column.tsx", 'flex-1 overflow-y-auto px-2 pb-2 space-y-2 min-h-[60px]"', "board-end-room"],
  ["components/boards/kanban/kanban-board.tsx", "flex flex-col gap-4 overflow-auto flex-1 p-4", "board-end-room"],
  ["components/boards/table/table-view.tsx", '"board-end-room flex-1 overflow-auto"', "board-end-room"],
  ["components/boards/backlog/backlog-view.tsx", 'flex-1 overflow-auto">', "board-end-room"],
  ["components/boards/raid/raid-view.tsx", "ref={setNodeRef}", "board-end-room"],
  ["components/boards/calendar/calendar-view.tsx", 'flex-1 overflow-auto p-4">', "board-end-room"],
  ["components/boards/roadmap/roadmap-view.tsx", 'flex-1 overflow-auto">', "board-end-room"],
  ["components/boards/timeline/release-timeline-view.tsx", 'flex-1 overflow-auto">', "board-end-room"],
  ["components/boards/ceremony/ceremony-board.tsx", '"flex-1 overflow-y-auto py-6"', "board-end-room"],
  ["components/boards/dashboard/widget-grid.tsx", "overflow-auto p-4 md:block", "board-end-room"],
  ["components/boards/timeline/timeline-view.tsx", "relative flex flex-1 items-start overflow-auto", "board-end-pad"],
  ["components/boards/cfd/cfd-view.tsx", "flex-1 p-4 min-h-0", "board-end-pad"],
];

describe("each board view's scroll box carries Team layout's end room", () => {
  it.each(ROOM)("%s", (file, marker, cls) => {
    expect(line(file, marker)).toContain(cls);
  });

  it("the flat Kanban's columns carry it; swimlane columns do not (the lane box does)", () => {
    const board = src("components/boards/kanban/kanban-board.tsx");
    const uses = board.split("<KanbanColumn").slice(1).map((u) => u.slice(0, u.indexOf("/>")));
    expect(uses).toHaveLength(2);
    expect(uses.filter((u) => /^\s+endRoom\s*$/m.test(u))).toHaveLength(1);
    expect(uses[1]).toMatch(/^\s+endRoom\s*$/m);
  });

  it("the Table's bulk bar stays above the button", () => {
    expect(line("components/boards/table/table-view.tsx", "sticky bottom-4 z-20")).toContain("board-end-bar");
  });

  it("all three OKR views", () => {
    const okr = src("components/okrs/okr-board.tsx");
    expect(okr.match(/board-end-room flex-1 overflow-auto/g)).toHaveLength(3);
  });

  it("full screen and Present mode keep their own room, no end room inside", () => {
    expect(line("components/boards/timeline/timeline-view.tsx", "relative flex flex-1 items-start overflow-auto")).toContain('!fullscreen && "board-end-pad"');
    expect(line("components/boards/ceremony/ceremony-board.tsx", '"flex-1 overflow-y-auto py-6"')).toContain('!presenting && "board-end-room"');
  });

  it("the Dashboard's last blocks carry it in Team layout only; the By team panels do not", () => {
    const dash = src("components/boards/dashboard/dashboard-view.tsx");
    expect(dash).toContain('const endRoom = useTeamLayout().teamLayout ? "board-end-room" : undefined;');
    expect(dash).toContain('cn("flex-1 overflow-auto p-4", endRoom)');
    expect(dash).toContain('cn("hidden md:block flex-1 overflow-auto p-4", endRoom)');
    expect(dash).toContain("endRoom={!!endRoom}");
    expect(dash).toContain('<div className="p-3 md:p-4">\n          <TeamPanels');
  });
});
