import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { ApiKeyScope } from "@/lib/auth/api-key-scopes";
import { ApiKeysManager } from "./api-keys-manager";

vi.mock("@/lib/query/json-fetcher", () => ({ jsonFetch: vi.fn().mockResolvedValue([]) }));
vi.mock("@/lib/query/keys", async (orig) => ({ ...(await orig<object>()), useOrgQueryKey: (k: string) => ["org", k] }));
vi.mock("@/lib/query/use-org-mutation", () => ({ useOrgMutation: () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false }) }));

it("a key that changes something is shown to see it too, and can't keep one without the other", async () => {
  const scopes = (["read", "notes:read", "notes:write", "items:write"] as ApiKeyScope[]).map((scope) => ({ scope, refusal: null }));
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ApiKeysManager orgId="o" currentUserId="u" managesAll mintsWithoutLimit createRefusal={null} memberKeysOff={false} scopes={scopes} />
    </QueryClientProvider>,
  );
  fireEvent.click((await screen.findAllByRole("button", { name: /create/i }))[0]);
  const group = within(await screen.findByRole("group", { name: /scopes/i }));
  const box = (scope: string) => group.getByText(scope, { selector: "code" }).closest("label")!.querySelector("input")!;
  fireEvent.click(box("notes:write"));
  expect(box("notes:read")).toBeChecked();
  expect(box("read")).not.toBeChecked();
  fireEvent.click(box("notes:read"));
  expect(box("notes:write")).not.toBeChecked();
});
