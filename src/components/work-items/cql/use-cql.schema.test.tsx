// @vitest-environment jsdom
//
// useCqlSchema's `failed` (USMCPO-64): a switch or schema read that failed is
// not a switch-off, so a board with a query to apply can say so rather than
// fall back to the legacy filter bar.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, waitFor, cleanup, act } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/acme/projects/ENG/boards/b1",
}));
vi.mock("@/lib/query/json-fetcher", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/query/json-fetcher")>();
  return { ...actual, jsonFetch: vi.fn() };
});

import { useCqlSchema } from "./use-cql";
import { jsonFetch, FetchError } from "@/lib/query/json-fetcher";

const SCHEMA = { version: 1, fields: [], customFields: [], functions: [] };
let flag: () => unknown;
let schema: () => unknown;
beforeEach(() => {
  flag = () => ({ enabled: true, canManage: false });
  schema = () => SCHEMA;
  vi.mocked(jsonFetch).mockReset();
  vi.mocked(jsonFetch).mockImplementation((async (url: string) => {
    if (url.endsWith("/query-language")) return flag();
    if (url.endsWith("/cql/schema")) return schema();
    return null;
  }) as never);
});
afterEach(cleanup);

const mount = () => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 } } });
  return renderHook(() => useCqlSchema("o1"), {
    wrapper: ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>,
  });
};
const calls = (suffix: string) => vi.mocked(jsonFetch).mock.calls.filter(([u]) => String(u).endsWith(suffix));

describe("useCqlSchema: failed", () => {
  it("a read that works is not failed", async () => {
    const { result } = mount();
    await waitFor(() => expect(result.current.enabled).toBe(true));
    expect(result.current.failed).toBe(false);
  });

  it("the flag answering 500 is failed, and retry reads the flag again", async () => {
    flag = () => Promise.reject(new FetchError(500, null, "Server error"));
    const { result } = mount();
    await waitFor(() => expect(result.current.failed).toBe(true));
    expect(result.current.enabled).toBe(false);
    expect(result.current.isLoading).toBe(false);
    expect(result.current.error).toBeInstanceOf(FetchError);
    flag = () => ({ enabled: true, canManage: false });
    act(() => result.current.retry());
    await waitFor(() => expect(result.current.enabled).toBe(true));
    expect(result.current.failed).toBe(false);
    expect(calls("/query-language")).toHaveLength(2);
  });

  it("the schema answering 500 with the flag on is failed, and retry reads the schema again", async () => {
    schema = () => Promise.reject(new FetchError(500, null, "Server error"));
    const { result } = mount();
    await waitFor(() => expect(result.current.failed).toBe(true));
    expect(result.current.enabled).toBe(false);
    schema = () => SCHEMA;
    act(() => result.current.retry());
    await waitFor(() => expect(result.current.enabled).toBe(true));
    expect(result.current.failed).toBe(false);
    expect(calls("/query-language")).toHaveLength(1);
    expect(calls("/cql/schema")).toHaveLength(2);
  });

  it("a schema 404 (switched off since the flag was read) is a switch-off, not failed", async () => {
    schema = () => Promise.reject(new FetchError(404, null, "Not found"));
    const { result } = mount();
    await waitFor(() => expect(calls("/cql/schema")).toHaveLength(1));
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.enabled).toBe(false);
    expect(result.current.failed).toBe(false);
  });

  it("the flag off is a switch-off, not failed", async () => {
    flag = () => ({ enabled: false, canManage: false });
    const { result } = mount();
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.failed).toBe(false);
    expect(calls("/cql/schema")).toHaveLength(0);
  });
});
