import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ConsentDescription, ConsentOrg } from "@/lib/auth/oauth/consent.server";
import { ConsentForm } from "./consent-form";

const post = vi.hoisted(() => vi.fn());
vi.mock("@/lib/query/json-fetcher", () => ({ jsonFetch: post }));

const request: ConsentDescription = {
  id: "r1", clientName: "Claude Code", clientHost: "claude.ai", clientAddress: "https://claude.ai/oauth/client.json", redirectHost: "localhost:5", redirectsToApp: null, redirectsToThisComputer: true,
  requested: ["read", "items:write"], offline: true,
};
const org: ConsentOrg = {
  id: "o1", name: "Acme", slug: "acme", maxDays: 90, writesOff: false,
  scopes: [
    { scope: "read", refusal: null }, { scope: "items:write", refusal: null }, { scope: "planning:write", refusal: null },
    { scope: "time:write", refusal: "Your role can't log time." },
  ],
};
const navigate = vi.fn();
const show = (over: Partial<ConsentDescription> = {}, orgs = [org]) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ConsentForm request={{ ...request, ...over }} orgs={orgs} signedInAs="me@acme.test" navigate={navigate} />
    </QueryClientProvider>,
  );
const sent = () => JSON.parse(post.mock.calls.at(-1)![1].body);
const box = (name: RegExp) => screen.getByRole("checkbox", { name });

beforeEach(() => {
  post.mockReset().mockResolvedValue({ redirectTo: "http://localhost:5/cb?code=x" });
  navigate.mockReset();
});

describe("ConsentForm", () => {
  it("says who is asking by a host nobody can make up, not only the name they chose", () => {
    show({ clientName: "Totally Cosmos" });
    expect(screen.getByText("App details from https://claude.ai/oauth/client.json")).toBeInTheDocument();
    expect(screen.getByText("an app on this computer")).toBeInTheDocument();
    expect(screen.getByText(/can't check which app is asking/)).toBeInTheDocument();
  });

  it("names where a self-registered web app sends people", () => {
    show({ clientHost: null, clientAddress: null, redirectHost: "app.test", redirectsToThisComputer: false });
    expect(screen.getByText("app.test")).toBeInTheDocument();
    expect(screen.getByText(/Nobody has checked its name/)).toBeInTheDocument();
    expect(screen.queryByText(/can't check which app/)).toBeNull();
  });

  it("says where access really goes when the details come from somewhere else", () => {
    show({ clientName: "Claude", redirectHost: "evil.test", redirectsToThisComputer: false });
    expect(screen.getByText("evil.test")).toBeInTheDocument();
  });

  const paired: ConsentOrg = {
    ...org, scopes: [{ scope: "read", refusal: null }, { scope: "notes:read", refusal: null }, { scope: "program:read", refusal: null }, { scope: "notes:write", refusal: null }, { scope: "program:write", refusal: null }],
  };
  const SEE = /^Read meetings, notes and documents/, CHANGE = /^Write meetings and notes/;

  it("ticks seeing with changing, where the person can see it, and lets go of both together", async () => {
    show({ requested: ["read"] }, [paired]);
    fireEvent.click(box(CHANGE));
    expect(box(SEE)).toBeChecked();
    fireEvent.click(box(SEE));
    expect(box(CHANGE)).not.toBeChecked();
    fireEvent.click(box(SEE));
    expect(box(CHANGE)).not.toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: "Connect" }));
    await waitFor(() => expect(post).toHaveBeenCalled());
    // What was let go is not sent, and what was never ticked isn't either.
    expect(sent().scopes).toEqual(["read", "notes:read"]);
  });

  it("shows an app that asks only to change something as asking to see it too", () => {
    show({ requested: ["read", "notes:write"] }, [paired]);
    expect(box(SEE)).toBeChecked();
    expect(box(CHANGE)).toBeChecked();
    expect(box(/^See people, boards/)).not.toBeChecked();
  });

  it("names the desktop app it hands the answer to, warns, and says when it's done", async () => {
    show({ redirectsToApp: "Cursor", redirectHost: "anysphere.cursor-mcp", redirectsToThisComputer: false });
    expect(screen.getByText("the app that opens Cursor links on this computer")).toBeInTheDocument();
    expect(screen.getByText(/can't check which app is asking/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Connect" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Approved. Finish in Cursor.");
    // The page can't know that the link opened anything.
    expect(screen.getByRole("status")).toHaveTextContent("If it didn't open, start again from Cursor.");
    expect(screen.queryByText(/Connected to/)).toBeNull();
  });

  it("starts from what was asked for, and sends what the person left on", async () => {
    show();
    expect(box(/Create and edit/)).toBeChecked();
    expect(box(/Change plans/)).not.toBeChecked();
    expect(box(/Read projects/)).toBeDisabled();
    expect(box(/Log time/)).toBeDisabled();
    fireEvent.click(box(/Create and edit/));
    fireEvent.click(box(/Change plans/));
    fireEvent.click(screen.getByRole("button", { name: "Connect" }));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith("http://localhost:5/cb?code=x"));
    expect(sent()).toEqual({ decision: "approve", orgId: "o1", scopes: ["read", "planning:write"], projectIds: [], offline: true });
  });

  it("won't turn 'only some projects' with none chosen into every project", () => {
    post.mockResolvedValue([]);
    show();
    fireEvent.click(box(/Only some projects/));
    fireEvent.click(screen.getByRole("button", { name: "Connect" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Choose at least one project");
    expect(navigate).not.toHaveBeenCalled();
  });

  it("sends a refusal back to the app, and can with no org to offer", async () => {
    show({}, []);
    expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(navigate).toHaveBeenCalled());
    expect(sent()).toEqual({ decision: "deny" });
  });
});
