/**
 * What the security settings page says after a save that revoked credentials:
 * turning on Require MFA deletes the API keys of people who can't manage keys
 * and revokes every calendar link and connected app in the org. Null when nothing went, since a
 * save that revoked nothing needs no more than the usual confirmation.
 */
export function revokedOnSaveText(saved: { apiKeysRevoked?: number; calendarFeedsRevoked?: number; connectedAppsRevoked?: number } | undefined): string | null {
  const keys = saved?.apiKeysRevoked ?? 0;
  const links = saved?.calendarFeedsRevoked ?? 0;
  const apps = saved?.connectedAppsRevoked ?? 0;
  const parts = [
    keys > 0 ? `${keys} API ${keys === 1 ? "key" : "keys"}` : null,
    links > 0 ? `${links} calendar ${links === 1 ? "link" : "links"}` : null,
    apps > 0 ? `${apps} connected ${apps === 1 ? "app" : "apps"}` : null,
  ].filter((p): p is string => p !== null);
  if (parts.length === 0) return null;
  return `Saved. ${parts.length > 2 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}` : parts.join(" and ")} ${keys + links + apps === 1 ? "was" : "were"} revoked.`;
}
