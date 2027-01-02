import { describe, expect, it } from "vitest";
import { detectMarkings } from "./markings";

describe("detectMarkings", () => {
  const banners = ["CUI", "FOUO", "NOFORN", "CUI//SP-EXPT", "Controlled\nUnclassified Information"];

  it.each(banners)("finds %j at the start of a line, in text, in a record, and in a record already made into JSON", (banner) => {
    for (const before of ["", "intro\n", "intro\r\n", "\t", "a\u2028", "a\u000b"]) {
      const text = `${before}${banner}\nbody`;
      expect(detectMarkings(text), JSON.stringify(text)).toBe(true);
      expect(detectMarkings({ items: [{ id: "1", text }] }), JSON.stringify(text)).toBe(true);
      expect(detectMarkings(JSON.stringify({ text })), JSON.stringify(text)).toBe(true);
    }
  });

  it("isn't thrown by a real backslash before the marking", () => {
    for (const text of ["C:\\FOUO", "\\nCUI", "\\CUI"]) {
      expect(detectMarkings({ text: `${text} CUI` })).toBe(true);
    }
    expect(detectMarkings({ text: "C:\\FOUO" })).toBe(true);
  });

  it("still leaves ordinary words alone", () => {
    for (const text of ["acuity", "foul play", "line\nacuity", "les\nmots", "see https://example.com/a", "circuit\ncuisine"]) {
      expect(detectMarkings({ text }), text).toBe(false);
      expect(detectMarkings(text), text).toBe(false);
    }
  });

  it.each([
    "https://fedramp.gov/x", "see http://www.federalregister.gov", "HTTPS://LES.example.com", "http://nfs-server/share", "//fedramp.gov/logo.png",
    'src="//les.example.com/a.js"', "(//nf-cdn.example.org)", "ftp://federal:8080/", "wss://fed-stream/x", "s3://fed-data/x.csv", "ssh://les@host/x", "git+ssh://nf-host/r.git", "postgres://fed:pw@db/x", "postgresql://nf/x", "mongodb+srv://fed/x", "file:///fed/x", "rediss://les:6379", "url:https://federal/x",
  ])("reads %j as a web address", (text) => {
    expect(detectMarkings(text)).toBe(false);
    expect(detectMarkings({ text: `a\n${text}` })).toBe(false);
  });

  it.each(["SECRET//NF", "S//NF.See below", "U//FED ONLY", "//LES", "// NF", "SECRET//SP-EXPT", "C//PROPIN", "(U//FEDCON)", "//NF see https://a.gov", "Classification://FED ONLY", "Handling: //NF", "Reviews://LES", "Level://NF", "legit://FED ONLY", "ps3://NF", "https://a.gov S//NF"])(
    "still reads %j as a marking", (text) => {
      expect(detectMarkings(text)).toBe(true);
      expect(detectMarkings({ text: `a\n${text}` })).toBe(true);
    });

  it("treats what it can't read as marked", () => {
    const loop: Record<string, unknown> = {};
    loop.self = loop;
    expect(detectMarkings(loop)).toBe(true);
    expect(detectMarkings({ n: BigInt(1) })).toBe(true);
  });
});
