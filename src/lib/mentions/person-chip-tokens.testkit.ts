// Test-only helper: the tokens in `text` that the chat renderer would show as
// a PERSON chip. Mirrors `renderInline` in `components/chat/markdown-content.tsx`
// (renderInline keeps its own copy of the token regex; this uses TOKEN_RE, the
// same pattern, with flags `gi` and the type rule `isEntityType(t) ? t : "user"`).
// `markdown-content.person-text.test.tsx` ties this to the real renderer.
import { TOKEN_RE, isEntityType } from "./refs";

export function personChipTokens(text: string): string[] {
  const re = new RegExp(TOKEN_RE.source, "gi");
  return [...text.matchAll(re)]
    .filter((m) => !isEntityType(m[1]) || m[1] === "user")
    .map((m) => m[0]);
}
