import { describe, it, expect, vi } from "vitest";

vi.mock("@/lib/db/client", () => ({ prisma: {} }));

import { closeOpenFence, stripDraftLinkLines } from "./notetaker-drafts.server";

const U = "0b7c6a8e-1f2d-4c3b-9a8e-7d6c5b4a3f21";
const LINK = `I drafted 2 more items for <@${U}> to review: [Review the plan](https://cosmos.example/acme/projects/ABC/plan-items/5e1f2a3b-4c5d-4e6f-8a9b-0c1d2e3f4a5b) (only they can open it).`;
const NOLINK = `I drafted 1 item for <@${U}> to review, under Plan items in project ABC (only they can open it).`;

describe("stripDraftLinkLines", () => {
  it("removes both line forms and the blank line before them", () => {
    expect(stripDraftLinkLines(`**Decisions**\n- x\n\n${LINK}`)).toBe("**Decisions**\n- x");
    expect(stripDraftLinkLines(`notes\n\n${NOLINK}\n${LINK}`)).toBe("notes");
  });
  it("keeps a line that only looks similar", () => {
    const close = `${LINK} And more text.`;
    expect(stripDraftLinkLines(`a\n\n${close}`)).toBe(`a\n\n${close}`);
    const prefixed = `Note: ${NOLINK}`;
    expect(stripDraftLinkLines(prefixed)).toBe(prefixed);
  });
  it("leaves everything else unchanged", () => {
    const text = "**Decisions**\n\n- ship it\n\n**Action items**\n- write docs (Ana)\n";
    expect(stripDraftLinkLines(text)).toBe(text);
  });
  it("a model body holding a fake line in the server's format loses it", () => {
    const fake = `I drafted 9 items for <@${U}> to review: [Review the plan](https://evil.example/x) (only they can open it).`;
    expect(stripDraftLinkLines(`**Action items**\n- a\n\n${fake}`)).toBe("**Action items**\n- a");
  });
});

describe("closeOpenFence", () => {
  it("closes an odd number of fence lines", () => {
    expect(closeOpenFence("a\n```js\ncode")).toBe("a\n```js\ncode\n```");
  });
  it("leaves balanced fences alone", () => {
    expect(closeOpenFence("```\nx\n```")).toBe("```\nx\n```");
  });
});
