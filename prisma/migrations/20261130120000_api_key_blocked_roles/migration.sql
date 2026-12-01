-- org_security_settings.api_key_blocked_roles: the org roles whose people may
-- not hold API keys in this org (src/lib/auth/api-key-policy.ts
-- `keyInactiveReason`, reason "role_blocked").
--
-- Additive. The default, an empty list, blocks no role: every existing org
-- keeps exactly the behaviour it had, and no key changes state on deploy.
-- A constant default on a new column is a catalog-only change in Postgres 11+
-- (no table rewrite).
--
-- IF NOT EXISTS, so an interrupted deploy can run it again.
ALTER TABLE "org_security_settings"
  ADD COLUMN IF NOT EXISTS "api_key_blocked_roles" "OrgRole"[] NOT NULL DEFAULT ARRAY[]::"OrgRole"[];
