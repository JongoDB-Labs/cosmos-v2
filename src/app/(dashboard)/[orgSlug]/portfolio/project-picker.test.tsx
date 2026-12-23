// USMCPO-93: picking a project in the real picker keeps the view you are on.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

import { ProjectPicker } from "./project-picker";

const projects = [
  { key: "ALPHA", name: "Alpha" },
  { key: "BETA", name: "Beta" },
];

beforeEach(() => push.mockClear());

describe("ProjectPicker", () => {
  it("on People, picking a project goes to that project's People view", () => {
    render(<ProjectPicker orgSlug="acme" projects={projects} selectedKey={null} view="people" />);
    fireEvent.change(screen.getByRole("combobox", { name: "Project" }), { target: { value: "ALPHA" } });
    expect(push).toHaveBeenCalledTimes(1);
    const url = new URL(push.mock.calls[0][0], "http://x");
    expect(url.pathname).toBe("/acme/portfolio");
    expect(url.searchParams.get("project")).toBe("ALPHA");
    expect(url.searchParams.get("view")).toBe("people");
  });

  it("picking All projects keeps the view and drops the project", () => {
    render(<ProjectPicker orgSlug="acme" projects={projects} selectedKey="ALPHA" view="calendar" />);
    fireEvent.change(screen.getByRole("combobox", { name: "Project" }), { target: { value: "" } });
    const url = new URL(push.mock.calls[0][0], "http://x");
    expect(url.searchParams.get("project")).toBeNull();
    expect(url.searchParams.get("view")).toBe("calendar");
  });
});
