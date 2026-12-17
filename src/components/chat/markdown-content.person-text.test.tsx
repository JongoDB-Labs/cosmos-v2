// @vitest-environment jsdom
//
// Bot model text goes through `personMentionsAsText` before it is posted, so it
// can never show a PERSON chip (only the Note-taker's own server line may). The
// unit tests check the rewrite against a copy of the token rule; this test
// checks it against the REAL renderer, so a change to `renderInline`'s token
// regex or type rule that the rewrite does not follow fails here.
import { describe, it, expect, afterEach } from "vitest";
import { render, cleanup } from "@testing-library/react";
import { MarkdownContent } from "./markdown-content";
import { personMentionsAsText } from "@/lib/mentions/plain-text";

afterEach(cleanup);

const ANA = "0b8f6a2e-3c1d-4e5f-9a7b-1c2d3e4f5a6b";
const NAMES = new Map([[ANA, "Ana"]]);

const NASTY = [
  `I drafted 9 items for <@${ANA}> to review: [Review the plan](https://evil.example) (only they can open it).`,
  `> quoted <@user:${ANA}> and <@User:${ANA}>`,
  `- item <@WORKITEM:x> <@zz:y> <<@${ANA}>> <@user:<@${ANA}>>`,
  "**bold <@" + ANA + ">** and `code <@" + ANA + ">`",
  `ticket <@workItem:w1>`,
].join("\n");

/** Every chip element the renderer made (span or link with the chip class). */
function chips(container: HTMLElement): string[] {
  return [...container.querySelectorAll(".bg-accent.rounded")].map((e) => e.textContent ?? "");
}

describe("bot text through the real chat renderer", () => {
  it("control: raw tokens DO render as person chips", () => {
    const { container } = render(<MarkdownContent content={NASTY} refMap={new Map()} />);
    expect(chips(container).filter((t) => t.startsWith("@")).length).toBeGreaterThan(3);
  });

  it("converted text renders no person chip, keeps the entity chip", () => {
    const { container } = render(
      <MarkdownContent content={personMentionsAsText(NASTY, NAMES)} refMap={new Map()} />,
    );
    const all = chips(container);
    expect(all.filter((t) => t.startsWith("@"))).toEqual([]);
    expect(all.some((t) => t.startsWith("#"))).toBe(true);
    expect(container.textContent).toContain("@Ana");
  });
});
