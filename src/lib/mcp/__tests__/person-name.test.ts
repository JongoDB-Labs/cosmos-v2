import { describe, expect, it } from "vitest";
import { hasName, hasNoVisibleName, mixesAlphabets, nameKey, plainText, shownName, startOf, visibleText } from "../person-name";

describe("a name as the approval page shows it", () => {
  it("carries no address of its own: the real one has its own line", () => {
    for (const [typed, shown] of [
      ["Dana Lee (dana@corp.com)", "Dana Lee"], ["Dana Lee <dana@corp.com>", "Dana Lee"], ["dana@corp.com Dana Lee", "Dana Lee"],
      ["Dana Lee \uFF08dana\uFF20corp.com\uFF09", "Dana Lee"], ["Dana Lee dana\uFE6Bcorp.com", "Dana Lee"], ["Dana Lee [ dana@corp.com ]", "Dana Lee"],
      ["Dana Lee (dana @ corp.com)", "Dana Lee"], ["Dana Lee (dana@ corp.com)", "Dana Lee"], ['Dana Lee "dana"@corp.com', "Dana Lee"],
      ['Dana Lee ("dana lee" @ "corp.com")', "Dana Lee"], ["Dana Lee \u201Cdana\u201D@\u201Ccorp.com\u201D", "Dana Lee"], ["Dana Lee (dana\u200B@\u200Bcorp.com)", "Dana Lee"], ["Dana Lee dana@mail.corp.co.uk", "Dana Lee"], ["Dana Lee dana@b\u00FCcher.example", "Dana Lee"], ["Dana Lee dana@corp\u3002com", "Dana Lee"],
      ["Dana Lee", "Dana Lee"], ["O'Neil-Sm\u00EDth, J.", "O'Neil-Sm\u00EDth, J."],
    ]) expect(shownName(typed), JSON.stringify(typed)).toBe(shown);
  });

  it("keeps an @ that isn't in an address", () => {
    for (const typed of ["Jane Doe @ Acme", "Jon (@jon)", "@jon", "Jane @Acme Ltd.", "Jane @ Acme. Sales", "Sam @ 9.30", "Dana Lee @", "dana@corp"]) expect(shownName(typed), JSON.stringify(typed)).toBe(typed);
  });

  it("is no name at all when nothing but an address, or nothing to see, is there", () => {
    for (const typed of ["dana@corp.com", "<dana@corp.com>", '"dana" @ "corp.com"', "dana\uFF20corp\uFF0Ecom", "\u200B", ""]) {
      expect(shownName(typed), JSON.stringify(typed)).toBe("No name");
      expect(hasName(typed), JSON.stringify(typed)).toBe(false);
    }
    expect(hasName("Jon (@jon)")).toBe(true);
  });

  it("has no character that hides, or turns the text around", () => {
    for (const c of ["\u200B", "\u200D", "\u2060", "\uFEFF", "\u00AD", "\u202E", "\u202A", "\u2066", "\u2069", "\u200F", "\u034F", "\u3164", "\u2800", "\uFE0F", "\u{E0041}", "\u0007"]) {
      expect(shownName(`Dana${c} Lee`), c.codePointAt(0)!.toString(16)).toBe("Dana Lee");
      expect(plainText(`a${c}b`)).toBe("ab");
    }
    expect(plainText("one\n\u2028two\t three")).toBe("one two three");
  });

  it("is the same name to someone reading it, however it was typed", () => {
    const key = nameKey("Dana Lee");
    for (const twin of [
      "dana lee", " Dana  Lee ", "Dana\u00A0Lee", "Dana\u200B Lee", "D\u2060ana Lee", "Dana Lee (dana@corp.com)", "Dana Lee (dana @ corp.com)", "\uFF24\uFF41\uFF4E\uFF41 Lee",
      "Dana Lee\u202C", "D\u00E1na Lee", "Da\u0301na Lee", "Dan\u0323a\u0332 Lee",
    ]) expect(nameKey(twin), JSON.stringify(twin)).toBe(key);
    expect(nameKey("Dana Leigh")).not.toBe(key);
    // Marks that are part of how a script spells stay: these are two names.
    expect(nameKey("\u0930\u093E\u092E")).not.toBe(nameKey("\u0930\u092E"));
  });
});

describe("the name of a thing", () => {
  it("is what can be seen of it, or a plain statement that nothing can", () => {
    expect(visibleText("  Launch\u200B ")).toBe("Launch");
    for (const blank of ["", " ", "\u200B", "\u2060\uFEFF", "\u3164", "\u2800", "\n\t"]) {
      expect(visibleText(blank), JSON.stringify(blank)).toBe("(no visible name)");
      expect(hasNoVisibleName(visibleText(blank))).toBe(true);
      expect(hasNoVisibleName(blank)).toBe(true);
    }
    expect(hasNoVisibleName("Launch")).toBe(false);
  });
});

describe("the start of a long text", () => {
  it("is cut between whole characters, as a reader counts them", () => {
    // A thumb with a skin tone, a flag, a letter with its accent: each one character, of two to four parts.
    for (const c of ["\u{1F44D}\u{1F3FD}", "\u{1F1F3}\u{1F1F4}", "e\u0301", "\u{1F600}"]) {
      const cut = startOf(c.repeat(30), 10);
      expect(cut, c).toBe(`${c.repeat(9)}\u2026`);
      expect(startOf(c.repeat(10), 10), c).toBe(c.repeat(10));
    }
    expect(startOf("short")).toBe("short");
    expect(startOf("x".repeat(81))).toBe(`${"x".repeat(79)}\u2026`);
  });
  it("doesn't grow without end when one character is made of thousands of parts", () => {
    expect(startOf(`a${"\u0301".repeat(50_000)}b`.repeat(3), 10).length).toBeLessThan(200);
  });
});

describe("a word that mixes alphabets", () => {
  it("is flagged: Latin with Cyrillic or Greek letters that look like it", () => {
    for (const name of ["D\u0430na Lee", "Dana L\u0435\u0435", "\u0391lice", "B\u03BFb", "Dana Lee-\u0421o"]) expect(mixesAlphabets(name), JSON.stringify(name)).toBe(true);
  });

  it("isn't a name with accents, one wholly in another script, or one written in two", () => {
    for (const name of [
      "Dana Lee", "Jos\u00E9 Mu\u00F1oz", "Zo\u00EB \u0141ukasz \u00D8rsted", "Nguy\u1EC5n Th\u1ECB", "\u0418\u0432\u0430\u043D \u041F\u0435\u0442\u0440\u043E\u0432", "\u0391\u03BB\u03AD\u03BE\u03B7\u03C2",
      "\u0418\u0432\u0430\u043D Petrov", "\u738B\u5C0F\u660E", "\u5C71\u7530 \u592A\u90CE", "\u30BF\u30ED\u30A6\u5C71\u7530", "\uAE40\uBBFC\uC218", "\u0930\u093E\u092E Kumar", "\u0645\u062D\u0645\u062F", "Anna2 O'Brien", "",
    ]) expect(mixesAlphabets(name), JSON.stringify(name)).toBe(false);
  });
});
