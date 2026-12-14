/**
 * The correlation id a plan of many work items is created under.
 *
 * It is the batch id with its UUID version digit (the 15th character) set to
 * `8`. Every other correlation id, and every batch id, is a version 4 UUID, so
 * a run whose correlation id has that digit came from one batch commit (or a
 * chain it started). The rule engine counts all such runs of a rule as one run
 * toward its five-minute budget, with no lookup: deleting the batch, its
 * creator or its project changes nothing.
 *
 * Only the batch commit service may make one (batch-marker.arch.test.ts).
 */

/** Index of the UUID version digit in the canonical 36-character form. */
const VERSION_AT = 14;
export const BATCH_MARKER_VERSION = "8";

export function batchCorrelationId(batchId: string): string {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(batchId)) throw new Error("A batch id is a UUID.");
  const id = batchId.toLowerCase();
  return id.slice(0, VERSION_AT) + BATCH_MARKER_VERSION + id.slice(VERSION_AT + 1);
}

export function isBatchCorrelation(correlationId: string): boolean {
  return correlationId.length === 36 && correlationId[VERSION_AT] === BATCH_MARKER_VERSION;
}
