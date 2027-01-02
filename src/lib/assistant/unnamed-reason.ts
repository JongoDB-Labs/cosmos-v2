/**
 * Why something can't be agreed to, said where a name would have been. PURE.
 *
 * Said for the kind of thing, never for the one asked about: that a note is
 * private, or a comment hidden, is itself what the person may not be told.
 * And only what is so: neither of these can be deleted from Cosmos's own pages
 * by the person asking, so it doesn't send them there.
 */
const FOR_KIND: Readonly<Record<string, string>> = {
  delete_note: "Only its author can open or delete a private note: if this is someone else's, ask them.",
  delete_comment: "A comment that was hidden, or is marked above what your organization may read, isn't shown in its ticket either: ask an administrator to look at why.",
};

/** `place` is where they were about to say yes: "approved here", "confirmed in chat". */
export const unnamedReason = (tool: string, place: string): string =>
  ["Part of this is gone, has no visible name, or is something you can't open, so it can't be " + place + ".", FOR_KIND[tool]].filter(Boolean).join(" ");
