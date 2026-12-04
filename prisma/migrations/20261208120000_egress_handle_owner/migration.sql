-- egress_handles.user_id / org_id: the user and org whose run minted the handle
-- (src/lib/ai/egress/handles.ts `HandleScope`). A handle now resolves only for the
-- same conversation, user and org.
--
-- Additive and nullable: existing rows keep their data and get NULL in both
-- columns. resolveHandle refuses a row with no user or org, so a handle minted
-- before this migration simply stops resolving (fail closed). Handles are short-
-- lived (a TTL sweep deletes them), so nothing needs a backfill.
--
-- org_id cascades on org delete, like every org-scoped table, so a deleted
-- tenant's handles go with it. user_id has no foreign key, like conversation_id:
-- the TTL sweep owns the row's lifetime.
-- IF NOT EXISTS / a guarded constraint, so an interrupted deploy can run it again.
ALTER TABLE "egress_handles" ADD COLUMN IF NOT EXISTS "user_id" UUID;
ALTER TABLE "egress_handles" ADD COLUMN IF NOT EXISTS "org_id" UUID;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'egress_handles_org_id_fkey') THEN
    ALTER TABLE "egress_handles"
      ADD CONSTRAINT "egress_handles_org_id_fkey"
      FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
