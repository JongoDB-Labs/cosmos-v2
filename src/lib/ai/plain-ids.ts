/**
 * Ids as Cosmos writes them. PURE.
 *
 * The database reads a UUID in capitals as the same one; a comparison in code
 * doesn't. So a call that waits for a person's yes has its ids put in one form
 * once, where its arguments are read, and is shown, hashed and run in that form.
 * Only what is a UUID is touched: an id of another service (a Gmail thread, a
 * Jira project) can mean something else in small letters.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const plain = (v: unknown) => (typeof v === "string" && UUID.test(v) ? v.toLowerCase() : v);

/** `args` with every id among its `…Id` and `…Ids` arguments in small letters, and no id twice in a list. */
export const plainIds = (args: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(args).map(([k, v]) =>
    /(^id|Id)$/.test(k) ? [k, plain(v)]
      : /(^ids|Ids)$/.test(k) && Array.isArray(v) ? [k, [...new Set(v.map(plain))]] : [k, v]));
