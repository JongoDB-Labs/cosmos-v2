// @vitest-environment jsdom
//
// USMCPO-58 1d — useStandupSummary on its own: the error, Retry, switch-off
// and placeholder paths (PR #1519 review B1–B6).
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import type { ReactNode } from "react";
import { renderHook, act, waitFor, cleanup } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const keys = vi.hoisted(() => ({ calls: [] as unknown[][] }));

vi.mock("next/navigation", () => ({
  usePathname: () => "/acme/projects/P1/boards/b1",
}));
vi.mock("@/lib/query/keys", async (orig) => {
  const real = (await orig()) as typeof import("@/lib/query/keys");
  return {
    ...real,
    useOrgQueryKey: (...parts: unknown[]) => {
      keys.calls.push(parts);
      return real.useOrgQueryKey(...parts);
    },
  };
});

import { useStandupSummary, type StandupSummaryState } from "./use-standup-summary";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}

/** Per stand-up POST, in order: a status to answer with, and/or a hold. */
let next: ({ status?: number; hold?: Promise<void> } | undefined)[];
let posts: { ids: string[]; signal: AbortSignal | null | undefined }[];

beforeEach(() => {
  next = [];
  posts = [];
  keys.calls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_input: string, init?: RequestInit) => {
      const { ids } = JSON.parse(String(init?.body)) as { ids: string[] };
      posts.push({ ids, signal: init?.signal });
      const plan = next.shift();
      if (plan?.hold) {
        const signal = init?.signal;
        await new Promise<void>((resolve, reject) => {
          plan.hold!.then(resolve);
          signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
        });
      }
      if (plan?.status) return new Response(JSON.stringify({ error: "no" }), { status: plan.status });
      const items = ids.map((id) => ({ id, changes: [], inProgress: false, movedToDone: false, newComments: 0, blocked: true }));
      return new Response(JSON.stringify({ items }), { status: 200 });
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

interface Props {
  cardIds: string[];
  enabled: boolean;
}

function setup(initial: Props) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
  const kinds: StandupSummaryState["kind"][] = [];
  const view = renderHook(
    (p: Props) => {
      const s = useStandupSummary({ orgId: "o1", projectId: "p1", boardId: "b1", settled: true, ...p });
      if (kinds[kinds.length - 1] !== s.kind) kinds.push(s.kind);
      return s;
    },
    { wrapper, initialProps: initial },
  );
  return { ...view, kinds, qc };
}

const WAIT = { timeout: 4000 };

describe("useStandupSummary — errors and Retry", () => {
  it("B1: Retry after a FIRST-load failure stays 'retrying' (error and Retry kept) until it ends", async () => {
    next.push({ status: 500 });
    const { result } = setup({ cardIds: ["w1"], enabled: true });
    await waitFor(() => expect(result.current.kind).toBe("error"), WAIT);
    const held = deferred();
    next.push({ hold: held.promise });
    act(() => result.current.retry());
    await waitFor(() => expect(posts.length).toBe(2), WAIT);
    expect(result.current.kind).toBe("retrying");
    expect(result.current.summaryById).toBeNull();
    held.resolve();
    await waitFor(() => expect(result.current.kind).toBe("loaded"), WAIT);
    expect(result.current.summaryById?.get("w1")).toBeTruthy();
  });

  it("B2: after a failed group, a new card set loads with no old markers as placeholder", async () => {
    const { result, rerender } = setup({ cardIds: ["w1"], enabled: true });
    await waitFor(() => expect(result.current.kind).toBe("loaded"), WAIT);
    expect(result.current.summaryById?.get("w1")).toBeTruthy();
    next.push({ status: 500 });
    rerender({ cardIds: ["w1", "w2"], enabled: true });
    await waitFor(() => expect(result.current.kind).toBe("error"), WAIT);
    const held = deferred();
    next.push({ hold: held.promise });
    rerender({ cardIds: ["w1", "w3"], enabled: true });
    await waitFor(() => expect(posts.length).toBe(3), WAIT);
    expect(result.current.summaryById?.get("w1")).toBeUndefined();
    held.resolve();
    await waitFor(() => expect(result.current.kind).toBe("loaded"), WAIT);
    expect(result.current.summaryById?.get("w3")).toBeTruthy();
  });

  it("B3: switching off during a fetch, then on again, never reports an error", async () => {
    const held = deferred();
    next.push({ hold: held.promise });
    const { result, rerender, kinds } = setup({ cardIds: ["w1"], enabled: true });
    await waitFor(() => expect(posts.length).toBe(1), WAIT);
    rerender({ cardIds: ["w1"], enabled: false });
    await waitFor(() => expect(posts[0].signal?.aborted).toBe(true), WAIT);
    rerender({ cardIds: ["w1"], enabled: true });
    await waitFor(() => expect(result.current.kind).toBe("loaded"), WAIT);
    expect(posts.length).toBe(2);
    expect(kinds).not.toContain("error");
  });

  it("B4: the card set becoming empty after an error clears the error (no dead Retry)", async () => {
    next.push({ status: 500 });
    const { result, rerender } = setup({ cardIds: ["w1"], enabled: true });
    await waitFor(() => expect(result.current.kind).toBe("error"), WAIT);
    rerender({ cardIds: [], enabled: true });
    await waitFor(() => expect(result.current.kind).toBe("loaded"), WAIT);
    expect(result.current.summaryById?.size).toBe(0);
  });
});

describe("useStandupSummary — off and keys", () => {
  it("B5: the query key is built through useOrgQueryKey", async () => {
    const { result, qc } = setup({ cardIds: ["w1"], enabled: true });
    await waitFor(() => expect(result.current.kind).toBe("loaded"), WAIT);
    expect(keys.calls).toContainEqual(["board-standup", "b1"]);
    const cached = qc.getQueryCache().getAll().map((q) => q.queryKey.slice(0, 4));
    expect(cached).toContainEqual(["org", "acme", "board-standup", "b1"]);
  });

  it("B6: off, a card-set change starts no ids timer; on again uses the new set at once", async () => {
    const { result, rerender } = setup({ cardIds: ["w1"], enabled: false });
    const spy = vi.spyOn(globalThis, "setTimeout");
    rerender({ cardIds: ["w1", "w2"], enabled: false });
    rerender({ cardIds: ["w1", "w2", "w3"], enabled: false });
    expect(spy.mock.calls.filter((c) => c[1] === 500)).toHaveLength(0);
    spy.mockRestore();
    rerender({ cardIds: ["w1", "w2", "w3"], enabled: true });
    await waitFor(() => expect(result.current.kind).toBe("loaded"), WAIT);
    expect(posts.length).toBe(1);
    expect(posts[0].ids.sort()).toEqual(["w1", "w2", "w3"]);
  });
});
