// The pages that only redirect, with no sign-in check of their own: the target
// stays on this site whatever the params hold.
import { describe, it, expect, vi } from "vitest";

const redirect = vi.fn();
vi.mock("next/navigation", () => ({ redirect: (to: string) => redirect(to) }));

import AssistantRedirect from "./assistant/page";
import AccountingIndexPage from "./accounting/page";
import ThemesRedirect from "./settings/themes/page";
import BoardsIndexPage from "./projects/[projectKey]/boards/page";

const PAGES = [
  ["assistant", AssistantRedirect, "/acme"],
  ["accounting", AccountingIndexPage, "/acme/accounting/finance"],
  ["settings/themes", ThemesRedirect, "/acme/settings/organization"],
  ["boards", BoardsIndexPage, "/acme/projects/FSC"],
] as const;

describe.each(PAGES)("%s", (_name, Page, normal) => {
  const go = async (orgSlug: string) => {
    redirect.mockClear();
    await Page({ params: Promise.resolve({ orgSlug, projectKey: "FSC" }) });
    expect(redirect).toHaveBeenCalledTimes(1);
    return redirect.mock.lastCall?.[0] as string;
  };

  it("leaves a normal slug as it is", async () => {
    expect(await go("acme")).toBe(normal);
  });

  it("stays on this site when the slug holds a slash or a backslash", async () => {
    for (const slug of ["/other.example", "\\other.example"]) {
      expect(new URL(await go(slug), "https://here.example").host).toBe("here.example");
    }
  });
});
