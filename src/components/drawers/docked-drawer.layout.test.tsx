// @vitest-environment jsdom
//
// The docked drawer narrows so the page keeps room (USMCPO-103).
//
// It used to show its whole stored width on any desktop window, so with the
// sidebar open a 768-1024 window left the page 0-300px. Now it shows
// min(stored, room) (never under 320), and the stored width is never written by
// the layout: it comes back when the window is wide again. A resize drag saves
// once, on release, only when the drawer ends at a different width than it
// started.
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { useEffect } from "react";
import { render, screen, cleanup, act, fireEvent } from "@testing-library/react";

let desktop = true;
vi.mock("@/lib/hooks/use-media-query", () => ({ useMediaQuery: () => desktop }));
vi.mock("@/components/providers/permissions-provider", () => ({
  usePermissions: () => ({ can: () => true }),
}));
const assistantMounts = { n: 0 };
vi.mock("@/components/assistant/assistant-panel", () => ({
  AssistantPanel: function AssistantStub() {
    useEffect(() => {
      assistantMounts.n++;
    }, []);
    return <div>assistant body</div>;
  },
}));
vi.mock("./panels/chat-panel", () => ({ ChatPanel: () => null }));
vi.mock("./panels/notes-panel", () => ({ NotesPanel: () => null }));
vi.mock("./panels/feedback-panel", () => ({ FeedbackPanel: () => null }));
vi.mock("./panels/meetings-panel", () => ({ MeetingsPanel: () => null }));

import { DrawerProvider, useDrawers } from "./drawer-provider";
import { DockedDrawer } from "./docked-drawer";

const WIDTH_KEY = "cosmos:drawer-width";

// A plain localStorage: jsdom's is a Proxy that vi.spyOn cannot see through.
const setItem = vi.fn();
let stored: Record<string, string> = {};
const realStorage = window.localStorage;
const widthWrites = () =>
  setItem.mock.calls.filter((c) => c[0] === WIDTH_KEY).map((c) => c[1]);

let api: ReturnType<typeof useDrawers>;
function Grab() {
  const d = useDrawers();
  useEffect(() => {
    api = d;
  });
  return null;
}

function setViewport(w: number, fire = true) {
  Object.defineProperty(window, "innerWidth", { value: w, configurable: true, writable: true });
  if (fire) act(() => void window.dispatchEvent(new Event("resize")));
}

function tree(sidebar: number) {
  return (
    <DrawerProvider>
      <Grab />
      <DockedDrawer orgId="org-1" orgSlug="acme" userId="u1" sidebarWidth={sidebar} />
    </DrawerProvider>
  );
}

/** Mount at a window, sidebar and stored width, with the Assistant open. */
function mount(viewport: number, sidebar: number, storedWidth?: number) {
  if (storedWidth !== undefined) stored[WIDTH_KEY] = String(storedWidth);
  setViewport(viewport, false);
  const r = render(tree(sidebar));
  act(() => api.open("assistant"));
  return { ...r, setSidebar: (s: number) => r.rerender(tree(s)) };
}

const aside = () => document.getElementById("cosmos-drawer") as HTMLElement;
const asideW = () => aside().style.width;
const cssVar = () => document.documentElement.style.getPropertyValue("--cosmos-drawer-w");
const handle = () => screen.getByRole("separator", { name: "Resize drawer" });

const press = (clientX: number, pointerId = 1) =>
  act(() => void fireEvent.pointerDown(handle(), { pointerId, buttons: 1, clientX }));
/** A pointer event on window: jsdom has no PointerEvent, so pointerId is set by hand. */
function ptr(type: string, pointerId = 1, init: MouseEventInit = {}) {
  const ev = new MouseEvent(type, { bubbles: true, ...init });
  Object.defineProperty(ev, "pointerId", { value: pointerId });
  return ev;
}
function moveEvent(clientX: number, buttons = 1, pointerId = 1) {
  return ptr("pointermove", pointerId, { clientX, buttons });
}
const move = (clientX: number, buttons = 1, pointerId = 1) =>
  act(() => void window.dispatchEvent(moveEvent(clientX, buttons, pointerId)));
const fire = (ev: Event) => act(() => void window.dispatchEvent(ev));
const up = (pointerId = 1) => fire(ptr("pointerup", pointerId));
const wait = (ms = 250) => act(() => void vi.advanceTimersByTime(ms));

beforeEach(() => {
  vi.useFakeTimers();
  desktop = true;
  setItem.mockReset();
  stored = {};
  assistantMounts.n = 0;
  Object.defineProperty(window, "localStorage", {
    value: {
      getItem: (k: string) => stored[k] ?? null,
      setItem,
      removeItem: () => {},
      clear: () => {},
    },
    configurable: true,
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  Object.defineProperty(window, "localStorage", { value: realStorage, configurable: true });
  setViewport(1024, false);
});

describe("DockedDrawer — narrows to fit", () => {
  it("920, sidebar open, default 460 -> 320, and publishes 320", () => {
    mount(920, 256);
    expect(asideW()).toBe("320px");
    expect(cssVar()).toBe("320px");
  });

  it("768 -> 320 with the sidebar open or collapsed", () => {
    mount(768, 256);
    expect(asideW()).toBe("320px");
    expect(cssVar()).toBe("320px");
    cleanup();
    mount(768, 56);
    expect(asideW()).toBe("320px");
  });

  it("1440, sidebar collapsed, stored 900 -> 872", () => {
    mount(1440, 56, 900);
    expect(asideW()).toBe("872px");
    expect(cssVar()).toBe("872px");
  });

  it("follows the sidebar: 456 -> 320 -> 456 at 1024", () => {
    const { setSidebar } = mount(1024, 56, 900);
    expect(asideW()).toBe("456px");
    setSidebar(256);
    expect(asideW()).toBe("320px");
    setSidebar(56);
    expect(asideW()).toBe("456px");
  });

  it("is 320, not the stored 900, while isDesktop still lags a window under 768", () => {
    mount(700, 0, 900);
    expect(asideW()).toBe("320px");
  });

  it("never writes the stored width; it comes back when the window widens", () => {
    stored[WIDTH_KEY] = "600";
    mount(1440, 256);
    wait();
    setItem.mockReset();
    expect(asideW()).toBe("600px");
    setViewport(768);
    expect(asideW()).toBe("320px");
    wait();
    expect(api.width).toBe(600);
    expect(widthWrites()).toEqual([]);
    setViewport(1440);
    expect(asideW()).toBe("600px");
    wait();
    expect(widthWrites()).toEqual([]);
  });

  it("keeps one assistant mount across resizes", () => {
    const { setSidebar } = mount(1440, 56, 900);
    setViewport(920);
    setViewport(768);
    setSidebar(256);
    setViewport(1440);
    expect(assistantMounts.n).toBe(1);
  });

  it("publishes 40 minimized, 0 closed and 0 after unmount", () => {
    const { unmount } = mount(1440, 56);
    act(() => api.minimize());
    expect(cssVar()).toBe("40px");
    act(() => api.close());
    expect(cssVar()).toBe("0px");
    act(() => api.open("assistant"));
    expect(cssVar()).toBe("460px");
    unmount();
    expect(cssVar()).toBe("0px");
  });
});

describe("DockedDrawer — resize drag saves once, on release", () => {
  it("a live drag shows the width but saves it only on release", () => {
    mount(1024, 56, 900); // shown 456, edge at 568
    expect(asideW()).toBe("456px");
    press(568);
    move(700);
    expect(asideW()).toBe("324px");
    expect(api.width).toBe(900);
    up();
    expect(api.width).toBe(324);
    wait();
    expect(widthWrites()).toEqual(["324"]);
  });

  it("a drag held at the cap saves nothing", () => {
    mount(920, 256, 900); // shown 320, edge at 600
    press(600);
    move(100);
    expect(asideW()).toBe("320px");
    move(700);
    expect(asideW()).toBe("320px");
    up();
    expect(api.width).toBe(900);
    wait();
    expect(widthWrites()).toEqual([]);
  });

  it("a drag held at the 320 floor saves nothing; a real one then does", () => {
    mount(1280, 256, 320); // cap 512, edge at 960
    press(960);
    move(1100);
    expect(asideW()).toBe("320px");
    up();
    wait();
    expect(widthWrites()).toEqual([]);
    press(960);
    move(900);
    expect(asideW()).toBe("380px");
    up();
    wait();
    expect(widthWrites()).toEqual(["380"]);
  });

  it("an off-centre grab at the cap does not jump the edge", () => {
    mount(1024, 56, 900); // shown 456 = cap, edge at 568
    press(570);
    for (const x of [100, 560, 569]) {
      move(x);
      expect(asideW()).toBe("456px");
    }
    up();
    wait();
    expect(widthWrites()).toEqual([]);
  });

  it("a drag that comes back to where it started saves nothing", () => {
    mount(1024, 56, 900);
    press(568);
    move(700);
    expect(asideW()).toBe("324px");
    move(568);
    expect(asideW()).toBe("456px");
    up();
    expect(api.width).toBe(900);
    wait();
    expect(widthWrites()).toEqual([]);
  });

  it("rounds a fractional pointer position", () => {
    mount(1024, 56, 900);
    press(568);
    const ev = moveEvent(0);
    Object.defineProperty(ev, "clientX", { value: 568.25 });
    fire(ev);
    up();
    wait();
    expect(widthWrites()).toEqual([]);
  });

  it("a window resize mid-drag ends it without saving (narrower)", () => {
    mount(1024, 56, 900);
    press(568);
    move(700);
    setViewport(920);
    expect(asideW()).toBe("352px");
    move(0);
    up();
    expect(asideW()).toBe("352px");
    expect(api.width).toBe(900);
    wait();
    expect(widthWrites()).toEqual([]);
  });

  it("a window resize mid-drag ends it without saving (wider)", () => {
    mount(1024, 56, 900);
    press(568);
    move(700);
    setViewport(1280);
    expect(asideW()).toBe("712px");
    move(0);
    up();
    expect(api.width).toBe(900);
    wait();
    expect(widthWrites()).toEqual([]);
  });

  it("a resize that leaves the cap unchanged still ends the drag", () => {
    mount(1920, 56, 900); // cap 900, edge at 1020
    press(1020);
    move(1220);
    expect(asideW()).toBe("700px");
    setViewport(1800);
    expect(asideW()).toBe("900px");
    up();
    wait();
    expect(widthWrites()).toEqual([]);
  });

  it("a height-only resize ends the drag", () => {
    mount(1920, 56, 900);
    press(1020);
    move(1220);
    expect(asideW()).toBe("700px");
    fire(new Event("resize")); // innerWidth unchanged
    expect(asideW()).toBe("900px");
    up();
    wait();
    expect(widthWrites()).toEqual([]);
  });

  it("a sidebar toggle mid-drag ends it without saving", () => {
    const { setSidebar } = mount(1920, 56, 900);
    press(1020);
    move(1220);
    expect(asideW()).toBe("700px");
    act(() => setSidebar(256)); // cap still 900
    expect(asideW()).toBe("900px");
    up();
    wait();
    expect(widthWrites()).toEqual([]);
  });

  const releases: [string, () => void][] = [
    ["pointercancel", () => fire(ptr("pointercancel"))],
    ["blur", () => fire(new Event("blur"))],
    ["lostpointercapture", () => fire(ptr("lostpointercapture"))],
    ["a move with no button", () => move(800, 0)],
  ];
  it.each(releases)("ending by %s saves a moved width once", (_name, end) => {
    mount(1024, 56, 900);
    press(568);
    move(700);
    end();
    expect(api.width).toBe(324);
    wait();
    expect(widthWrites()).toEqual(["324"]);
  });
  it.each(releases)("ending by %s with no move saves nothing", (_name, end) => {
    mount(1024, 56, 900);
    press(568);
    end();
    wait();
    expect(widthWrites()).toEqual([]);
  });

  it("a second press by the same pointer on an unfinished drag starts from what is shown", () => {
    mount(1024, 56, 900);
    press(568, 1);
    move(700, 1, 1);
    press(700, 1); // its release was missed
    move(650, 1, 1);
    expect(asideW()).toBe("374px");
    up(1);
    wait();
    expect(widthWrites()).toEqual(["374"]);
  });

  it("another pointer cannot take over, drive or end a live drag", () => {
    mount(1024, 56, 900);
    press(568, 1);
    move(700, 1, 1);
    expect(asideW()).toBe("324px");
    press(650, 2); // ignored: a drag is live
    move(600, 1, 2);
    expect(asideW()).toBe("324px");
    up(2);
    fire(ptr("pointercancel", 2));
    fire(ptr("lostpointercapture", 2));
    expect(api.width).toBe(900);
    move(650, 1, 1); // the first pointer still drives it
    expect(asideW()).toBe("374px");
    up(1);
    expect(api.width).toBe(374);
    wait();
    expect(widthWrites()).toEqual(["374"]);
  });

  it("Escape mid-drag minimizes and ends the drag without saving", () => {
    mount(1024, 56, 900);
    press(568);
    move(700);
    act(() => void fireEvent.keyDown(handle(), { key: "Escape" }));
    expect(api.minimized).toBe(true);
    move(600);
    up();
    expect(api.width).toBe(900);
    wait();
    expect(widthWrites()).toEqual([]);
    act(() => api.restore());
    expect(asideW()).toBe("456px");
  });

  it("a minimize from outside mid-drag ends the drag without saving", () => {
    mount(1024, 56, 900);
    press(568);
    move(700);
    act(() => api.minimize());
    up();
    expect(api.width).toBe(900);
    wait();
    expect(widthWrites()).toEqual([]);
  });
});

describe("DockedDrawer — Expand / Shrink by what is shown", () => {
  it("Expand is aria-disabled with no room, and a click does nothing", () => {
    mount(1024, 256, 460);
    const expand = screen.getByRole("button", { name: "Expand drawer" });
    expect(expand).toHaveAttribute("aria-disabled", "true");
    expect(expand).toHaveAttribute("title", "No room to expand");
    // no hover tint on a button that does nothing
    expect(expand.className).not.toMatch(/hover:/);
    act(() => expand.click());
    expect(api.width).toBe(460);
    wait();
    expect(widthWrites()).toEqual([]);
  });

  it("Expand shows as much as fits, then Shrink goes back to 460", () => {
    mount(1280, 256, 460);
    const expand = screen.getByRole("button", { name: "Expand drawer" });
    expect(expand).not.toHaveAttribute("aria-disabled");
    expect(expand.className).toMatch(/hover:bg-/);
    act(() => expand.click());
    expect(asideW()).toBe("512px");
    act(() => screen.getByRole("button", { name: "Shrink drawer" }).click());
    expect(asideW()).toBe("460px");
  });

  it("a stored 900 on a narrow window offers Expand (no room), not a Shrink that does nothing", () => {
    mount(920, 256, 900); // cap 320: Shrink to 460 would still show 320
    expect(asideW()).toBe("320px");
    expect(screen.queryByRole("button", { name: "Shrink drawer" })).toBeNull();
    expect(screen.getByRole("button", { name: "Expand drawer" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
  });

  it("a stored 900 with room past 460 offers Shrink, which narrows it", () => {
    mount(1280, 256, 900); // cap 512
    expect(asideW()).toBe("512px");
    act(() => screen.getByRole("button", { name: "Shrink drawer" }).click());
    expect(asideW()).toBe("460px");
  });
});

describe("DockedDrawer — phones", () => {
  it("is full width under 768, whatever the stored width", () => {
    desktop = false;
    mount(700, 0, 900);
    expect(asideW()).toBe("100%");
    expect(cssVar()).toBe("0px");
  });
});

describe("DockedDrawer — header fits at 320", () => {
  it("drops the active tool's text label at 920 with the sidebar open", () => {
    mount(920, 256);
    expect(screen.getByRole("button", { name: "Assistant" }).textContent).toBe("");
  });

  it("keeps the label at 1440", () => {
    mount(1440, 256, 460);
    expect(screen.getByRole("button", { name: "Assistant" }).textContent).toBe("Assistant");
  });

  it("keeps the phone's sm:inline label", () => {
    desktop = false;
    mount(700, 0, 320);
    const label = screen.getByRole("button", { name: "Assistant" }).querySelector("span");
    expect(label?.className).toBe("hidden sm:inline");
  });
});
