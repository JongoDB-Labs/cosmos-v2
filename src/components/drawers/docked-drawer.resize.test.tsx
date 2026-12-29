// @vitest-environment jsdom
//
// A resize drag must stop when it ends — by ANY route.
//
// The first version removed its listeners only on `pointerup`, so a drag that
// finished another way (pointercancel from an OS/trackpad gesture, the window
// losing focus, pointer capture lost) left `pointermove` live on `window`
// forever. It also never checked whether a button was still held, so from then
// on the drawer tracked the BARE pointer — its edge following the mouse with
// nothing pressed. Each later drag stacked another live listener, and each move
// also wrote to localStorage synchronously.
//
// Since USMCPO-103 a drag moves only the drawer's own shown width and calls
// `setWidth` once, on release, when the width changed. jsdom is 1024 wide and
// the sidebar is 0 here, so the drawer may be 320-512.
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, screen, cleanup, fireEvent, act } from "@testing-library/react";

vi.mock("@/lib/hooks/use-media-query", () => ({ useMediaQuery: () => true }));

const setWidth = vi.fn();
vi.mock("./drawer-provider", () => ({
  useDrawers: () => ({
    tool: "assistant",
    minimized: false,
    isShown: true,
    minimize: vi.fn(),
    restore: vi.fn(),
    seed: null,
    open: vi.fn(),
    openDrawer: vi.fn(),
    toggle: vi.fn(),
    close: vi.fn(),
    isOpen: (t: string) => t === "assistant",
    width: 460,
    setWidth,
  }),
  DRAWER_MIN_WIDTH: 320,
  DRAWER_MAX_WIDTH: 900,
}));
vi.mock("@/components/assistant/assistant-panel", () => ({ AssistantPanel: () => null }));
vi.mock("./panels/chat-panel", () => ({ ChatPanel: () => null }));
vi.mock("./panels/notes-panel", () => ({ NotesPanel: () => null }));
vi.mock("./panels/feedback-panel", () => ({ FeedbackPanel: () => null }));
vi.mock("./panels/meetings-panel", () => ({ MeetingsPanel: () => null }));

import { DockedDrawer } from "./docked-drawer";

/**
 * A pointer event jsdom will carry: MouseEvent has `buttons` and `clientX`;
 * jsdom has no PointerEvent, so `pointerId` is set by hand (the drag only
 * listens to the pointer that started it).
 */
function ptr(type: string, pointerId = 1, init: MouseEventInit = {}) {
  const ev = new MouseEvent(type, { bubbles: true, ...init });
  Object.defineProperty(ev, "pointerId", { value: pointerId });
  return ev;
}
const move = (clientX: number, buttons = 1, pointerId = 1) =>
  act(() => void window.dispatchEvent(ptr("pointermove", pointerId, { clientX, buttons })));
const fire = (ev: Event) => act(() => void window.dispatchEvent(ev));
const asideW = () => (document.getElementById("cosmos-drawer") as HTMLElement).style.width;

// The edge of a 460 drawer in a 1024 window.
const EDGE = 1024 - 460;

function startDrag() {
  render(<DockedDrawer orgId="o1" orgSlug="acme" userId="u1" sidebarWidth={0} />);
  const handle = screen.getByRole("separator", { name: "Resize drawer" });
  act(() => void fireEvent.pointerDown(handle, { pointerId: 1, buttons: 1, clientX: EDGE }));
  return handle;
}

beforeEach(() => setWidth.mockReset());
afterEach(cleanup);

describe("DockedDrawer — resize drag", () => {
  it("resizes while the pointer is down", () => {
    // Positive control for every "stops" case below: without it they would all
    // pass against a handler that never resized at all.
    startDrag();
    move(900);
    expect(asideW()).toBe("320px");
  });

  it("stops on pointerup", () => {
    startDrag();
    move(900);
    fire(ptr("pointerup"));
    expect(setWidth).toHaveBeenCalledTimes(1);
    expect(setWidth).toHaveBeenCalledWith(320);
    setWidth.mockReset();
    // A live listener would make this 512; a dragWidth left set, 320.
    move(400);
    expect(asideW()).toBe("460px");
    expect(setWidth).not.toHaveBeenCalled();
  });

  it("stops on pointercancel — an OS or trackpad gesture taking over", () => {
    startDrag();
    fire(ptr("pointercancel"));
    move(800);
    expect(asideW()).toBe("460px");
    expect(setWidth).not.toHaveBeenCalled();
  });

  it("stops when the window loses focus mid-drag", () => {
    startDrag();
    fire(new Event("blur"));
    move(800);
    expect(asideW()).toBe("460px");
    expect(setWidth).not.toHaveBeenCalled();
  });

  it("stops when pointer capture is lost", () => {
    startDrag();
    fire(ptr("lostpointercapture"));
    move(800);
    expect(asideW()).toBe("460px");
    expect(setWidth).not.toHaveBeenCalled();
  });

  it("stops on the next move if the release was missed entirely", () => {
    // The backstop. No pointerup, no cancel, no blur — just a move with no
    // button held, which is exactly what a bare mouse looks like.
    startDrag();
    move(800, 0);
    expect(asideW()).toBe("460px");
    move(700, 1); // and it stays stopped
    expect(asideW()).toBe("460px");
    expect(setWidth).not.toHaveBeenCalled();
  });

  it("does not stack listeners across drags", () => {
    // Each drag used to add another live pointermove handler, so N lost drags
    // meant N handlers per mouse move.
    const add = vi.spyOn(window, "addEventListener");
    const handle = startDrag();
    fire(ptr("pointercancel"));
    act(() => void fireEvent.pointerDown(handle, { pointerId: 2, buttons: 1, clientX: EDGE }));
    move(900, 1, 2);
    const moves = add.mock.calls.filter((c) => c[0] === "pointermove");
    expect(moves.length).toBe(2);
    const first = moves[0][2] as AddEventListenerOptions;
    expect(first.signal?.aborted).toBe(true);
    fire(ptr("pointerup", 2));
    expect(setWidth).toHaveBeenCalledTimes(1);
    add.mockRestore();
  });
});
