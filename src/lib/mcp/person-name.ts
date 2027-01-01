/**
 * Names on the approval page. PURE.
 *
 * A display name is whatever its owner typed, and the page is where a person
 * decides by it. What protects them is the sign-in address on its own labelled
 * line, which nobody can choose. This only helps: it takes out what could pass
 * a name off as another's (an address inside it, characters that can't be seen
 * or that turn the text around) and notices names that read the same.
 *
 * It does not catch every lookalike. A word wholly in Cyrillic or Greek that
 * happens to look Latin, or "rn" for "m", gets by: that would take a table of
 * confusable characters, and the address is there for it.
 */

/** Control and format characters, and the letters that draw nothing: a name can differ by one and look the same. */
const UNSEEN = /[\p{C}\p{Default_Ignorable_Code_Point}\u2800]/gu;
/**
 * An address: something@somewhere.tld, either side quoted or not, spaced or not,
 * with any brackets around it. Without the last part it isn't one, and "Jane Doe
 * @ Acme" or "Jon (@jon)" is how someone signs their name.
 */
const LOCAL = String.raw`(?:"[^"]*"|[^\s()<>[\]{}",;@]+)`;
const HOST = String.raw`[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?(?:\.[\p{L}\p{N}-]+)*\.\p{L}[\p{L}\p{N}-]+`;
const ADDRESS = new RegExp(String.raw`[(<[{]?\s*${LOCAL}\s*@\s*(?:"\s*${HOST}\s*"|${HOST})\s*[)>\]}]?`, "gu");
/** Accents and the like, which can be added to any letter. Not the vowel signs some scripts are spelled with. */
const ACCENTS = /[\u0300-\u036f\u1ab0-\u1aff\u1dc0-\u1dff\u20d0-\u20ff\ufe20-\ufe2f]/g;

/** `text` on one line, with nothing in it that can't be seen or that changes its direction. (U+FEFF counts as white space, and draws none.) */
export const plainText = (text: string) => text.replace(/[^\S\uFEFF]+/gu, " ").replace(UNSEEN, "").replace(/ +/g, " ").trim();

const NO_VISIBLE_NAME = "(no visible name)";
/** The name of a thing as the page shows it, saying so when nothing of it can be seen. */
export const visibleText = (text: string) => plainText(text) || NO_VISIBLE_NAME;
/** Whether `shown` tells nobody what it is. Also of several names in one ("To do or ..."), and of nothing at all. */
export const hasNoVisibleName = (shown: string) => !plainText(shown) || shown.includes(NO_VISIBLE_NAME);

declare const CLEANED: unique symbol;
/** Text made by `label`, and so cleaned part by part. What shows a name asks for this type, so a bare string can't get there. */
export type Label = string & { readonly [CLEANED]: true };

/**
 * The one way to make a label: label`${kind} — ${name}`. Each part is cleaned
 * before they are joined, and one with nothing to see says so, which leaves the
 * whole unnamed (`hasNoVisibleName`). Cleaned only after joining, the other
 * parts would hide that one was missing.
 */
export const label = (fixed: TemplateStringsArray, ...parts: string[]): Label =>
  fixed.reduce((made, text, i) => made + visibleText(parts[i - 1]) + text) as Label;

const characters = new Intl.Segmenter(undefined, { granularity: "grapheme" });
/**
 * The first `length` characters of a text, as a reader counts them, the last
 * given up for a "…" when there are more: never half an emoji, or a letter
 * without its accent. (One made of endless parts is where it stops.)
 */
export function cutShort(text: string, length: number): string {
  if (text.length <= length) return text;
  let kept = "", beforeLast = "", count = 0;
  for (const { segment } of characters.segment(text.slice(0, length * 16))) {
    if (count === length || kept.length + segment.length > length * 12) return `${beforeLast}…`;
    beforeLast = count === length - 1 ? kept : kept + segment;
    kept += segment;
    count++;
  }
  return kept.length === text.length ? kept : `${beforeLast}…`;
}
/** A long text's start, cleaned before it is cut, or what can't be seen could push what can off the end. */
export const startOf = (text: string, length = 80): Label => cutShort(label`${text}`, length) as Label;

/** A person's is another matter: the address beside it says who they are. */
const NO_NAME = "No name";

/** A display name without what isn't one; empty when that is all there was. */
function usableName(displayName: string): string {
  const plain = plainText(displayName);
  // A full-width or small @, an ideographic full stop and curly quotes read as the plain ones.
  const folded = plain.normalize("NFKC").replace(/[\u201c\u201d\u201e\u201f\u00ab\u00bb]/g, '"').replace(/\u3002/g, ".");
  const without = folded.replace(ADDRESS, " ");
  return without === folded ? plain : plainText(without);
}

/** A display name as the page shows it. */
export const shownName = (displayName: string): string => usableName(displayName) || NO_NAME;
/** Whether there is a name there to go by. */
export const hasName = (displayName: string): boolean => usableName(displayName) !== "";

/** Two names with one key read as the same name. Of someone with no name to go by it says nothing (`hasName`). */
export const nameKey = (displayName: string) => usableName(displayName).normalize("NFKD").replace(ACCENTS, "").toLowerCase();

/** Whether one word of a name mixes Latin, Cyrillic and Greek letters, which no one's name does and a disguise must. */
export function mixesAlphabets(displayName: string): boolean {
  return shownName(displayName).split(/[^\p{L}\p{M}]+/u).some((word) =>
    [/\p{Script=Latin}/u, /\p{Script=Cyrillic}/u, /\p{Script=Greek}/u].filter((script) => script.test(word)).length > 1);
}

/** What tells a person apart besides their name, for whoever is asked to approve something about them. */
export interface Person {
  /** What they sign in with; null where this viewer may not see it. */
  email: string | null;
  /** Someone else here goes by what reads as the same name. */
  sameName: boolean;
  /** A word of the name mixes alphabets, as a lookalike does. */
  mixedAlphabets: boolean;
}

/** The same rows wherever a person is named for a decision: the approval page and the assistant's confirmation. */
export const personRows = (p: Person): { label: string; value: string }[] => [
  { label: "Signs in as", value: p.email ?? "hidden from you" },
  ...(p.sameName ? [{ label: "Careful", value: "someone else here has the same name" }] : []),
  ...(p.mixedAlphabets ? [{ label: "Careful", value: "this name mixes alphabets, so its letters may not be what they look like" }] : []),
];
