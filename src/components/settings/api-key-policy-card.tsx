"use client";

import { useId, useState } from "react";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Key } from "lucide-react";
import { FetchError, jsonFetch } from "@/lib/query/json-fetcher";
import { orgQueryKey, useOrgSlug } from "@/lib/query/keys";
import { useOrgMutation } from "@/lib/query/use-org-mutation";
import { notifyError } from "@/lib/errors/notify";
import { Button } from "@/components/ui/button";
import { SectionCard } from "@/components/ui/section-card";
import { ToggleSwitch } from "@/components/ui/toggle-switch";
import { BLOCKABLE_KEY_ROLES, type BlockableKeyRole } from "@/lib/auth/api-key-policy";

/** The org's key policy as the card edits it (PUT /api-keys/policy's body). */
export interface ApiKeyPolicyValue {
  memberApiKeysEnabled: boolean;
  blockedRoles: readonly string[];
}

const ROLE_LABEL: Record<BlockableKeyRole, string> = {
  BILLING_ADMIN: "Billing admin",
  MEMBER: "Member",
  VIEWER: "Viewer",
  GUEST: "Guest",
};

const ROLE_HINT: Partial<Record<BlockableKeyRole, string>> = {
  GUEST: "Only guests given API key rights by a custom role",
};

/** The master switch's label: e2e specs find it by this name. */
export const MEMBER_KEYS_SWITCH_LABEL = "Members can create their own API keys";

/** A role toggle's accessible name. */
export const roleToggleLabel = (role: BlockableKeyRole) => `${ROLE_LABEL[role]} role may create API keys`;

function normalise(v: ApiKeyPolicyValue): { memberApiKeysEnabled: boolean; blockedRoles: BlockableKeyRole[] } {
  return {
    memberApiKeysEnabled: v.memberApiKeysEnabled,
    // Only the blockable roles, in one order, so "changed?" compares like with like.
    blockedRoles: BLOCKABLE_KEY_ROLES.filter((r) => v.blockedRoles.includes(r)),
  };
}

/** The stored policy from a 409 "changed since this page loaded" refusal, else null. */
function staleCurrent(err: unknown): ReturnType<typeof normalise> | null {
  if (!(err instanceof FetchError) || err.status !== 409) return null;
  const current = (err.body as { current?: unknown } | null)?.current as Partial<ApiKeyPolicyValue> | undefined;
  if (!current || typeof current.memberApiKeysEnabled !== "boolean" || !Array.isArray(current.blockedRoles)) return null;
  return normalise({ memberApiKeysEnabled: current.memberApiKeysEnabled, blockedRoles: current.blockedRoles });
}

/**
 * "Who can create API keys": the org's switch and the roles allowed to hold
 * keys. Shown on the API keys page and on the Security page; both save
 * through PUT /api-keys/policy, which only SECURITY_MANAGE may call. The
 * Security page's own Save never sends these fields, and the card re-syncs
 * when its parent loads a newer policy. Each save also sends the policy the
 * card last saw (`expected`): if the stored one has moved on, the route
 * writes nothing and answers 409 with it, and the card shows it instead.
 *
 * `canEdit` is SECURITY_MANAGE. Without it (a key admin who isn't a security
 * admin) the card is read-only.
 */
export function ApiKeyPolicyCard({
  orgId,
  initial,
  canEdit,
  refreshPageOnSave = true,
}: {
  orgId: string;
  initial: ApiKeyPolicyValue;
  canEdit: boolean;
  /** False on the Security page: refreshing it would reload its settings and
   *  wipe that page's unsaved form. Its server render loads the saved policy on
   *  the next visit, and the re-sync below picks it up. */
  refreshPageOnSave?: boolean;
}) {
  const router = useRouter();
  const orgSlug = useOrgSlug();
  const qc = useQueryClient();
  const hintId = useId();
  // What the server holds, as of the last load or save.
  const [saved, setSaved] = useState(() => normalise(initial));
  const [draft, setDraft] = useState(() => normalise(initial));
  // A newer policy from the parent (the other page saved, then this page's data
  // reloaded) replaces both, unsaved edits included: saving a form built on the
  // old policy would quietly undo the other page's change.
  const initialKey = JSON.stringify(normalise(initial));
  const [seenInitial, setSeenInitial] = useState(initialKey);
  if (initialKey !== seenInitial) {
    setSeenInitial(initialKey);
    setSaved(normalise(initial));
    setDraft(normalise(initial));
  }
  const dirty =
    draft.memberApiKeysEnabled !== saved.memberApiKeysEnabled
    || draft.blockedRoles.join() !== saved.blockedRoles.join();

  const save = useOrgMutation<ApiKeyPolicyValue, Error, void>({
    mutationFn: () =>
      jsonFetch(`/api/v1/orgs/${orgId}/api-keys/policy`, {
        method: "PUT",
        body: JSON.stringify({ ...draft, expected: saved }),
      }),
    // The key list's "Not active" labels follow the policy.
    invalidate: [["api-keys"]],
    onSuccess: (data) => {
      const next = normalise(data ?? draft);
      setSaved(next);
      setDraft(next);
      // The Security page's settings query holds these fields too. Marked stale
      // without refetching: a refetch now would reset that page's unsaved form.
      void qc.invalidateQueries({ queryKey: orgQueryKey(orgSlug, "security-settings"), refetchType: "none" });
      // The API keys page decides Create key and its notices on the server.
      if (refreshPageOnSave) router.refresh();
      toast.success("API key policy saved");
    },
    onError: (err) => {
      const current = staleCurrent(err);
      if (current) {
        // Someone saved since this card loaded (or the browser restored an old
        // copy of the page): show what is stored now, unsaved edits dropped, so
        // the next save is judged against it.
        setSaved(current);
        setDraft(current);
        void qc.invalidateQueries({ queryKey: orgQueryKey(orgSlug, "security-settings"), refetchType: "none" });
        if (refreshPageOnSave) router.refresh();
      }
      notifyError(err, "Couldn't save who can create API keys.");
    },
  });

  const setRoleAllowed = (role: BlockableKeyRole, allowed: boolean) =>
    setDraft((d) => ({
      ...d,
      blockedRoles: BLOCKABLE_KEY_ROLES.filter((r) => (r === role ? !allowed : d.blockedRoles.includes(r))),
    }));

  const disabled = !canEdit || save.isPending;

  return (
    <SectionCard icon={Key} title="Who can create API keys" description="Each key acts as the person who made it">
      <div className="flex flex-col gap-4">
        <div className="flex items-center justify-between gap-4">
          <div>
            <p className="text-sm font-medium">{MEMBER_KEYS_SWITCH_LABEL}</p>
            <p className="text-xs text-muted-foreground">
              Turn this off and only admins can create keys. Keys that other members already made stop working
              until you turn it back on. When your organization requires single sign-on, a member&apos;s key works
              only if they made it while signed in through it; admins&apos; keys keep working.
            </p>
          </div>
          <ToggleSwitch
            aria-label={MEMBER_KEYS_SWITCH_LABEL}
            checked={draft.memberApiKeysEnabled}
            disabled={disabled}
            onCheckedChange={(v) => setDraft((d) => ({ ...d, memberApiKeysEnabled: v }))}
          />
        </div>

        <div className="flex flex-col gap-2">
          <p className="text-sm font-medium">Roles that can create keys</p>
          <p id={hintId} className="text-xs text-muted-foreground">
            Turning a role off stops its people&apos;s keys at once, even if a custom role gives them API key
            rights. Turning it back on makes those keys work again, unless they have expired. Key admins can
            always create keys.
          </p>
          <ul className="flex flex-col divide-y rounded-md border" aria-label="Roles that can create keys">
            {(["Owner", "Admin"] as const).map((label) => (
              <li key={label} className="flex items-center justify-between gap-4 px-3 py-2">
                <span className="text-sm">{label}</span>
                <span className="text-xs text-muted-foreground">Always</span>
              </li>
            ))}
            {BLOCKABLE_KEY_ROLES.map((role) => (
              <li key={role} className="flex items-center justify-between gap-4 px-3 py-2">
                <span className="flex min-w-0 flex-col">
                  <span className="text-sm">{ROLE_LABEL[role]}</span>
                  {ROLE_HINT[role] && <span className="text-xs text-muted-foreground">{ROLE_HINT[role]}</span>}
                </span>
                <ToggleSwitch
                  aria-label={roleToggleLabel(role)}
                  aria-describedby={hintId}
                  checked={!draft.blockedRoles.includes(role)}
                  // The switch decides first: with it off, no role but key admins may hold keys.
                  disabled={disabled || !draft.memberApiKeysEnabled}
                  onCheckedChange={(v) => setRoleAllowed(role, v)}
                />
              </li>
            ))}
          </ul>
          {!draft.memberApiKeysEnabled && (
            <p className="text-xs text-muted-foreground">
              Members can&apos;t create keys at all right now, whatever their role.
            </p>
          )}
        </div>

        {canEdit ? (
          <div className="flex justify-end">
            <Button disabled={!dirty || save.isPending} onClick={() => save.mutate()}>
              {save.isPending ? "Saving..." : "Save API key policy"}
            </Button>
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">Ask a security admin to change this.</p>
        )}
      </div>
    </SectionCard>
  );
}
