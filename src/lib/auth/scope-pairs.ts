/**
 * "Change" scopes and the "see" scope each needs. PURE and client-safe.
 *
 * Changing something shows it, so one without the other would be a promise
 * Cosmos can't keep. Rather than hand over the reading unsaid, the pair is made
 * visible: the forms tick and untick them together, and the server refuses a
 * change scope that comes without its see scope. What someone left unticked is
 * never granted. (`read` is not here: every connection has it, and says so.)
 */
const SEE_FOR: Readonly<Record<string, string>> = {
  "notes:write": "notes:read",
  "program:write": "program:read",
  "time:write": "time:read",
};

/** `chosen` with `scope` ticked or not, and its other half with it where that must follow. */
export function withScope<S extends string>(chosen: Iterable<S>, scope: S, on: boolean): Set<S> {
  const next = new Set<S>(chosen);
  if (on) {
    next.add(scope);
    if (SEE_FOR[scope]) next.add(SEE_FOR[scope] as S);
  } else {
    next.delete(scope);
    for (const [change, see] of Object.entries(SEE_FOR)) if (see === scope) next.delete(change as S);
  }
  return next;
}

/** The first change scope here without its see scope, with the one it needs; null when none is. */
export function missingSee(scopes: readonly string[]): { change: string; see: string } | null {
  const change = scopes.find((s) => SEE_FOR[s] && !scopes.includes(SEE_FOR[s]));
  return change ? { change, see: SEE_FOR[change] } : null;
}
