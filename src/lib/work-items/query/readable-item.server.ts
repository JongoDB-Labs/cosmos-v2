import type { AuthContext } from "@/lib/rbac/check";
import { hasPermission, Permission } from "@/lib/rbac/permissions";
import { getReadableProjectIds } from "./scope";
import { runWorkItemQuery, type IssueRow } from "./project";
import { resolveTicketKey } from "./ticket-key.server";

/**
 * One work item, by key ("ACME-12") or id, if `auth` may read it: the item-read
 * bit, then the same readable-project set and query the work-items list uses.
 * Null for anything they can't open. Every message Cosmos sends to a person
 * outside the app (Teams cards, Slack messages) reads the item through this,
 * as its recipient, at send time.
 */
export async function findReadableWorkItem(auth: AuthContext, orgId: string, ref: string): Promise<IssueRow | null> {
  if (!hasPermission(auth.permissions, Permission.ITEM_READ)) return null;
  const readable = await getReadableProjectIds(auth);
  if (!readable.length) return null;
  // Same rule as the item deep link, in one shared helper (old ids of a moved
  // project included).
  let id = ref;
  const fromKey = await resolveTicketKey(orgId, readable, ref);
  if (fromKey === null) return null;
  if (fromKey !== undefined) {
    id = fromKey;
  } else if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(ref)) {
    return null;
  }
  const r = await runWorkItemQuery({ orgId, allowedProjectIds: readable, filter: { ids: [id] }, sort: undefined, page: 1, pageSize: 1 });
  return r.data[0] ?? null;
}
