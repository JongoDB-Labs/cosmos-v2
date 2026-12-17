// @vitest-environment node
//
// `canonicalUuid` reads exactly the spellings Postgres reads, and prints what
// Postgres prints. Checked against the database, so the two cannot drift.
import { describe, expect, it } from "vitest";
import { prisma } from "@/lib/db/client";
import { canonicalUuid } from "./ids";

const ID = "ab12cd34-5e6f-4a7b-8c9d-0e1f2a3b4c5d";
const hex = ID.replaceAll("-", "");
const fours = hex.match(/.{4}/g)!;

const fromPostgres = async (text: string): Promise<string | null> => {
  try {
    const [row] = await prisma.$queryRaw<{ id: string }[]>`select ${text}::text::uuid::text as id`;
    return row.id;
  } catch (e) {
    if (String(e).includes("invalid input syntax for type uuid")) return null;
    throw e;
  }
};

describe("canonicalUuid agrees with Postgres", () => {
  it.each([
    ["the normal spelling", ID],
    ["upper case", ID.toUpperCase()],
    ["mixed case", ID.replace("ab", "aB")],
    ["no hyphens", hex],
    ["a hyphen every four", fours.join("-")],
    ["one hyphen after a group of four", `${hex.slice(0, 4)}-${hex.slice(4)}`],
    ["braces", `{${ID}}`],
    ["braces, no hyphens", `{${hex}}`],
  ])("reads %s", async (_name, text) => {
    expect(await fromPostgres(text)).toBe(ID);
    expect(canonicalUuid(text)).toBe(ID);
  });

  it.each([
    ["a urn prefix", `urn:uuid:${ID}`],
    ["a leading space", ` ${ID}`],
    ["a trailing space", `${ID} `],
    ["a trailing newline", `${ID}\n`],
    ["a double hyphen", ID.replace("-", "--")],
    ["a trailing hyphen", `${ID}-`],
    ["a hyphen inside a group", `ab-${hex.slice(2)}`],
    ["an opening brace only", `{${ID}`],
    ["a closing brace only", `${ID}}`],
    ["an opening brace and a trailing digit", `{${ID}0`],
    ["a leading digit and a closing brace", `0${ID}}`],
    ["too few digits", hex.slice(1)],
    ["too many digits", `${hex}0`],
    ["a letter outside hex", ID.replace("a", "g")],
    ["an empty string", ""],
  ])("refuses %s", async (_name, text) => {
    expect(await fromPostgres(text)).toBeNull();
    expect(canonicalUuid(text)).toBeNull();
  });

  it("is null for anything that is not a string", () => {
    for (const v of [null, undefined, 5, [ID], { id: ID }]) expect(canonicalUuid(v)).toBeNull();
  });
});
