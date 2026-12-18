-- Per-team allocation % (USMCPO-59).
--
-- team_members.allocation_percent: the share of the person's TOTAL time spent
-- on this team, the same unit as project_members.allocation_percent. Nullable
-- with no default, so adding it rewrites nothing; every existing row reads
-- "not set". Old code ignores the column, so an app rollback is safe.
--
-- One DO block, so the whole change is one statement and one transaction:
-- `prisma migrate deploy` sends a parsable multi-statement file one statement
-- at a time, and a failure halfway would leave the column without its check.
-- Re-runnable: the column and the constraint are each added only if missing.

DO $$ BEGIN
  ALTER TABLE "team_members" ADD COLUMN IF NOT EXISTS "allocation_percent" INTEGER;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'team_members_allocation_percent_range') THEN
    ALTER TABLE "team_members" ADD CONSTRAINT "team_members_allocation_percent_range"
      CHECK ("allocation_percent" IS NULL OR "allocation_percent" BETWEEN 0 AND 100);
  END IF;
END $$;
