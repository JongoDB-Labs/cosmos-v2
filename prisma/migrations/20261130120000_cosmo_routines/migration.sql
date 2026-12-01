-- Cosmo scheduled routines: personal, report-only checks (lib/routines).
-- Additive only: three new tables and their enums; no existing table changes.

-- CreateEnum
CREATE TYPE "CosmoRoutineCheck" AS ENUM ('DUPLICATES', 'STALE');

-- CreateEnum
CREATE TYPE "CosmoRoutinePausedBy" AS ENUM ('OWNER', 'ADMIN', 'SYSTEM');

-- CreateEnum
CREATE TYPE "CosmoRoutineTrigger" AS ENUM ('SCHEDULED', 'MANUAL');

-- CreateEnum
CREATE TYPE "CosmoRoutineRunStatus" AS ENUM ('PENDING', 'SUCCESS', 'NO_FINDINGS', 'FAILED', 'MISSED', 'SKIPPED');

-- CreateTable
CREATE TABLE "cosmo_routines" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "org_id" UUID NOT NULL,
    "owner_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "check" "CosmoRoutineCheck" NOT NULL,
    "params" JSONB NOT NULL DEFAULT '{}',
    "project_ids" UUID[] DEFAULT ARRAY[]::UUID[],
    "cron" TEXT NOT NULL,
    "timezone" TEXT NOT NULL DEFAULT 'UTC',
    "next_run_at" TIMESTAMP(3) NOT NULL,
    "actor_cap" TEXT NOT NULL,
    "notify_when_unchanged" BOOLEAN NOT NULL DEFAULT false,
    "paused_at" TIMESTAMP(3),
    "paused_reason" TEXT,
    "paused_by" "CosmoRoutinePausedBy",
    "consecutive_failures" INTEGER NOT NULL DEFAULT 0,
    "last_success_at" TIMESTAMP(3),
    "dup_cursor_at" TIMESTAMP(3),
    "dup_cursor_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "cosmo_routines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cosmo_routine_runs" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "org_id" UUID NOT NULL,
    "routine_id" UUID NOT NULL,
    "trigger" "CosmoRoutineTrigger" NOT NULL,
    "slot_at" TIMESTAMP(3) NOT NULL,
    "status" "CosmoRoutineRunStatus" NOT NULL DEFAULT 'PENDING',
    "truncated" BOOLEAN NOT NULL DEFAULT false,
    "findings" JSONB NOT NULL DEFAULT '[]',
    "total_count" INTEGER,
    "error" TEXT,
    "duration_ms" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cosmo_routine_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cosmo_routine_dismissals" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "routine_id" UUID NOT NULL,
    "item_a_id" UUID NOT NULL,
    "item_b_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cosmo_routine_dismissals_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "cosmo_routine_dismissals_routine_id_item_a_id_item_b_id_key" ON "cosmo_routine_dismissals"("routine_id", "item_a_id", "item_b_id");

-- CreateIndex
CREATE INDEX "cosmo_routines_org_id_idx" ON "cosmo_routines"("org_id");

-- CreateIndex
CREATE INDEX "cosmo_routines_owner_id_idx" ON "cosmo_routines"("owner_id");

-- CreateIndex
CREATE INDEX "cosmo_routine_runs_routine_id_created_at_idx" ON "cosmo_routine_runs"("routine_id", "created_at");

-- CreateIndex
CREATE INDEX "cosmo_routine_runs_status_created_at_idx" ON "cosmo_routine_runs"("status", "created_at");

-- AddForeignKey
ALTER TABLE "cosmo_routines" ADD CONSTRAINT "cosmo_routines_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cosmo_routines" ADD CONSTRAINT "cosmo_routines_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cosmo_routine_runs" ADD CONSTRAINT "cosmo_routine_runs_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cosmo_routine_runs" ADD CONSTRAINT "cosmo_routine_runs_routine_id_fkey" FOREIGN KEY ("routine_id") REFERENCES "cosmo_routines"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cosmo_routine_dismissals" ADD CONSTRAINT "cosmo_routine_dismissals_routine_id_fkey" FOREIGN KEY ("routine_id") REFERENCES "cosmo_routines"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cosmo_routine_dismissals" ADD CONSTRAINT "cosmo_routine_dismissals_item_a_id_fkey" FOREIGN KEY ("item_a_id") REFERENCES "work_items"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cosmo_routine_dismissals" ADD CONSTRAINT "cosmo_routine_dismissals_item_b_id_fkey" FOREIGN KEY ("item_b_id") REFERENCES "work_items"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- One scheduled run per slot, ever: the claim inserts the row in the same
-- transaction that moves next_run_at on. Manual runs (Run now) are outside it.
CREATE UNIQUE INDEX "cosmo_routine_runs_scheduled_slot_key" ON "cosmo_routine_runs"("routine_id", "slot_at") WHERE "trigger" = 'SCHEDULED';

-- The claim's scan: due routines that aren't paused.
CREATE INDEX "cosmo_routines_next_run_at_active_idx" ON "cosmo_routines"("next_run_at") WHERE "paused_at" IS NULL;
