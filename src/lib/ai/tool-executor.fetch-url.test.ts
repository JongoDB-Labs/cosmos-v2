// @vitest-environment node
//
// The dispatcher decides which link tool needs the link to be typed by the user:
// fetch_url does, fetch_found_url (asked about first) does not.
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db/client", () => ({ prisma: {} }));

import { executeTool } from "./tool-executor";
import { stubToolCtx } from "@/lib/testing/tool-auth";

const ctx = { ...stubToolCtx("11111111-1111-1111-1111-111111111111", "u1"), userTexts: ["summarize the docs"] };
// A name that never resolves (reserved .invalid), so nothing is sent either way.
const url = "https://docs.invalid/page";

describe("executeTool: which link tool needs a typed link", () => {
  it("fetch_url refuses a link the user did not type", async () => {
    const r = (await executeTool("fetch_url", { url }, ctx)) as { error?: string };
    expect(r.error).toMatch(/isn't in the user's own message/);
  });

  it("fetch_found_url skips the typed-link check and goes on to resolve the name", async () => {
    const r = (await executeTool("fetch_found_url", { url }, ctx)) as { error?: string };
    expect(r.error).toBeTruthy();
    expect(r.error).not.toMatch(/isn't in the user's own message/);
  });
});
