import { describe, it, expect } from "vitest";
import {
  mentionsToPlainText,
  personMentionIds,
  personMentionsAsText,
  userMentionLabels,
} from "./plain-text";
import { personChipTokens } from "./person-chip-tokens.testkit";
import { refKey } from "./refs";

const BOB = "516528f3-ff55-4f62-b3d9-3aa73f1c62cc";
const ALICE = "aefc3fab-0aa7-479f-aa9a-6ba37e04ce14";
const LABELS = userMentionLabels([
  { id: BOB, displayName: "Bob" },
  { id: ALICE, displayName: "Alice" },
]);

describe("mentionsToPlainText — the reported defect", () => {
  it("renders the person's NAME, not a hardcoded '@user'", () => {
    const out = mentionsToPlainText(`<@${BOB}> please review`, LABELS);
    expect(out).toBe("@Bob please review");
    // The exact string that shipped, asserted as gone.
    expect(out).not.toContain("@user");
  });

  it("resolves several distinct people in one body", () => {
    const out = mentionsToPlainText(`<@${BOB}> and <@${ALICE}> — thoughts?`, LABELS);
    expect(out).toBe("@Bob and @Alice — thoughts?");
  });

  it("resolves the same person mentioned twice", () => {
    // A module-level /g regex whose lastIndex leaks would drop the second hit.
    expect(mentionsToPlainText(`<@${BOB}> ping <@${BOB}>`, LABELS)).toBe("@Bob ping @Bob");
  });

  it("does not leak a raw uuid when the person cannot be resolved", () => {
    const out = mentionsToPlainText(`<@${BOB}> hi`, new Map());
    expect(out).toBe("@someone hi");
    expect(out).not.toContain(BOB);
  });
});

describe("mentionsToPlainText — the typed tokens the old regex missed", () => {
  // The shipped `/<@[0-9a-f-]{36}>/` matched ONLY the legacy people form, so
  // these survived verbatim into notification bodies.
  it("resolves a typed entity when a label is supplied", () => {
    const labels = new Map([[refKey("workItem", "W1"), "Falcon radar upgrade"]]);
    expect(mentionsToPlainText("see <@workItem:W1>", labels)).toBe(
      "see #Falcon radar upgrade",
    );
  });

  it("degrades an unresolved typed entity to its type, never the raw id", () => {
    const out = mentionsToPlainText("see <@workItem:abc123>", new Map());
    expect(out).toBe("see #work item");
    expect(out).not.toContain("abc123");
  });

  it("leaves no angle-bracket token behind for any entity type", () => {
    const body = "<@project:p1> <@note:n1> <@milestone:m1> <@risk:r1>";
    const out = mentionsToPlainText(body, new Map());
    expect(out).not.toContain("<@");
    expect(out).not.toContain(">");
  });

  it("treats an unknown type prefix as a person rather than throwing", () => {
    expect(mentionsToPlainText("<@wat:xyz>", new Map())).toBe("@someone");
  });
});

describe("mentionsToPlainText — leaves everything else alone", () => {
  it("returns text with no mentions unchanged", () => {
    expect(mentionsToPlainText("no mentions here", LABELS)).toBe("no mentions here");
  });

  it("handles empty and missing content", () => {
    expect(mentionsToPlainText("", LABELS)).toBe("");
    expect(mentionsToPlainText("")).toBe("");
  });

  it("works with no label map at all", () => {
    expect(mentionsToPlainText(`<@${BOB}> hi`)).toBe("@someone hi");
  });

  it("does not mangle an email address or a stray '<@'", () => {
    expect(mentionsToPlainText("mail bob@test.local", LABELS)).toBe("mail bob@test.local");
    expect(mentionsToPlainText("a < b @ c", LABELS)).toBe("a < b @ c");
  });
});

describe("userMentionLabels", () => {
  it("keys by refKey so it drops straight into the resolver", () => {
    expect(LABELS.get(refKey("user", BOB))).toBe("Bob");
  });

  it("is case-insensitive on the id, matching refKey's lowercasing", () => {
    const upper = userMentionLabels([{ id: BOB.toUpperCase(), displayName: "Bob" }]);
    expect(mentionsToPlainText(`<@${BOB}>`, upper)).toBe("@Bob");
  });

  it("is empty for an empty list", () => {
    expect(userMentionLabels([]).size).toBe(0);
  });
});

describe("personMentionsAsText — bot text never shows a person chip", () => {
  const ANA = "0b8f6a2e-3c1d-4e5f-9a7b-1c2d3e4f5a6b";
  const NAMES = new Map([[ANA, "Ana"]]);
  const conv = (s: string, names: ReadonlyMap<string, string> = NAMES) =>
    personMentionsAsText(s, names);

  it("turns a known person token into plain @Name", () => {
    expect(conv(`hi <@${ANA}> there`)).toBe("hi @Ana there");
  });

  it("uses @someone for an unknown person, never the id", () => {
    const out = conv(`hi <@${BOB}>`);
    expect(out).toBe("hi @someone");
    expect(out).not.toContain(BOB);
  });

  it("finds an upper-case id through the lower-case key", () => {
    expect(conv(`<@${ANA.toUpperCase()}>`)).toBe("@Ana");
  });

  it("converts every form the renderer shows as a person chip", () => {
    for (const t of [`<@user:${ANA}>`, `<@User:${ANA}>`, `<@WORKITEM:x>`, `<@zz:x>`]) {
      const out = conv(`a ${t} b`);
      expect(personChipTokens(out)).toEqual([]);
      expect(out).toMatch(/^a @\S+ b$/);
    }
    expect(conv(`<@user:${ANA}>`)).toBe("@Ana");
  });

  it("keeps entity tokens exactly", () => {
    const s = "see <@workItem:abc> in <@project:p1> with <@crmContact:c9>";
    expect(conv(s)).toBe(s);
  });

  it("returns clean text unchanged", () => {
    const s = "No tokens here. @Ana, <b>, <@ nope>, a < b > c.";
    expect(conv(s)).toBe(s);
  });

  it("uses @someone for a name that could change how the post renders", () => {
    const bad = ["<@x>", "[a](https://e.x)", "Ana\nB", "**A**", "`a`", "https://e.x", "a".repeat(65), "", "  "];
    for (const name of bad) {
      expect(conv(`<@${ANA}>`, new Map([[ANA, name]]))).toBe("@someone");
    }
  });

  it("keeps ordinary names, trimmed", () => {
    for (const name of ["Ana", "José María", "O'Neil", "Anne-Marie Smith", "Li Wei 2", "Zoë"]) {
      expect(conv(`<@${ANA}>`, new Map([[ANA, ` ${name} `]]))).toBe(`@${name}`);
    }
  });

  it("eats leading '<' so no new token forms", () => {
    expect(conv(`<<@${ANA}>>`)).toBe("@Ana>");
    expect(conv(`<<<@${ANA}>>>`)).toBe("@Ana>>");
    expect(personChipTokens(conv(`<@user:<@${ANA}>>`))).toEqual([]);
    // Entity token behind "<"s is kept as written.
    expect(conv("<<@workItem:x>")).toBe("<<@workItem:x>");
  });

  it("property: no person-chip token survives in nasty mixes", () => {
    const parts = ["<", "<", "@", ">", ":", "user", "User", "workItem", "WORKITEM", "zz", ANA, "x", "-", " ", "\n", "`"];
    let seed = 7;
    const rnd = (n: number) => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed % n;
    };
    for (let i = 0; i < 5000; i++) {
      let s = "";
      const len = 1 + rnd(30);
      for (let j = 0; j < len; j++) s += parts[rnd(parts.length)];
      const out = conv(s);
      expect(personChipTokens(out), JSON.stringify(s)).toEqual([]);
    }
  });

  it("stays fast on a long run of '<' (no quadratic backtracking)", () => {
    for (const s of ["<".repeat(100_000), "<".repeat(100_000) + "@"]) {
      const t = performance.now();
      conv(s);
      expect(performance.now() - t).toBeLessThan(100);
    }
  });
});

describe("personMentionIds", () => {
  it("lists lower-cased ids of person tokens only, once each", () => {
    const A = "0B8F6A2E-3C1D-4E5F-9A7B-1C2D3E4F5A6B";
    expect(
      personMentionIds(`<@${A}> <@user:${BOB}> <@workItem:w1> <@zz:q> <<@${A}>`),
    ).toEqual([A.toLowerCase(), BOB, "q"]);
  });
});
