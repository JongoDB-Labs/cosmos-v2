// @vitest-environment node
//
// Stored text is passed over in the database by MARKING_GUARD_SQL, and only what
// that picks out is judged by detectMarkings. So it may pick out too much, and
// may never miss: a miss is marked text shown to an outside model.
import { expect, it } from "vitest";
import { prisma } from "@/lib/db/client";
import { detectMarkings, MARKING_GUARD_SQL } from "./markings";

const guard = async (texts: string[]) =>
  (await prisma.$queryRaw<{ hit: boolean }[]>`
    SELECT t ~* ${MARKING_GUARD_SQL} AS hit FROM unnest(${texts}::text[]) WITH ORDINALITY AS s(t, i) ORDER BY i`).map((r) => r.hit);

const MARKED = [
  "CUI", "cui", "\u00e9CUI", "CUI\u00e9", "FOUO.", "NOFORN\n", "a\nCUI\nb", "a\u00a0CUI", "SP-CUI-1", "\\nCUI", "\\nNOFORN", "x\\u000bFOUO",
  "CONTROLLED UNCLASSIFIED INFORMATION", "Controlled\u00a0Unclassified\u2003Information", "controlled\n\tunclassified information",
  "CONTROLLED\\nUNCLASSIFIED\\nINFORMATION", "LAW ENFORCEMENT SENSITIVE", "law\u202fenforcement\u3000sensitive", "(LES)", "(les)",
  "S//NF", "S//\u00a0NF", "S// FED ONLY", "S//\\nNF", "S//NF.See", "//LES", "a//sp-expt", "(U)//PRVCY", "Classification://FED ONLY", `${"x".repeat(5000)} CUI`,
];
const PLAIN = ["acuity", "circuit", "_CUI", "CUI_x", "a lawful and controlled process", "the contract schedule", "https://example.com/a", "foul play", ""];

it("picks out every marked sample, and passes over ordinary text", async () => {
  expect(MARKED.filter((t) => !detectMarkings(t)), "samples must be marked").toEqual([]);
  const hits = await guard(MARKED);
  expect(MARKED.filter((_, i) => !hits[i])).toEqual([]);
  expect(await guard(PLAIN)).toEqual(PLAIN.map(() => false));
});

it("misses nothing detectMarkings finds, in 20,000 texts made of the pieces markings are made of", async () => {
  const PIECES = [
    "CUI", "FOUO", "NOFORN", "//", "/", "SP-", "FED", "NF", "LES", "(LES)", "PROPIN", "CONTROLLED", "UNCLASSIFIED", "INFORMATION", "LAW", "ENFORCEMENT", "SENSITIVE",
    " ", "\n", "\t", "\u00a0", "\u2003", "\u2028", "\u000b", "\\n", "\\t", "\\u000b", "\\", ":", "https:", "s:", "_", "-", ".", "a", "Z", "9", "\u00e9", "(", ")", '"', "fedramp.gov",
  ];
  // A fixed seed: the same texts each run.
  let seed = 20270101;
  const pick = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
  const texts = Array.from({ length: 20_000 }, () => {
    const t = Array.from({ length: 1 + pick(8) }, () => PIECES[pick(PIECES.length)]).join("");
    return pick(2) ? t : t.toLowerCase();
  });
  const hits = await guard(texts);
  const marked = texts.map((t) => detectMarkings(t));
  expect(marked.filter(Boolean).length, "the texts must exercise it").toBeGreaterThan(1_000);
  expect(texts.filter((_, i) => marked[i] && !hits[i]).map((t) => JSON.stringify(t))).toEqual([]);
});
