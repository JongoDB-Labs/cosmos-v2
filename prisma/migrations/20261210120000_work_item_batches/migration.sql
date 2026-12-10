-- Draft batches for planning many work items at once.
--
-- A batch holds the rows a person is planning (JSON) until they commit it; the
-- commit then creates every work item in one transaction. Only its creator can
-- see or change it.
--
-- Additive only: two new enum types and one new table with its indexes and
-- foreign keys. No existing table, column, index or row is changed.

-- CreateEnum
CREATE TYPE "WorkItemBatchStatus" AS ENUM ('DRAFT', 'COMMITTED', 'DISCARDED');

-- CreateEnum
CREATE TYPE "WorkItemBatchSource" AS ENUM ('WIZARD', 'ASSISTANT');

-- CreateTable
CREATE TABLE "work_item_batches" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "org_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "created_by_id" UUID NOT NULL,
    "source" "WorkItemBatchSource" NOT NULL DEFAULT 'WIZARD',
    "conversation_id" UUID,
    "status" "WorkItemBatchStatus" NOT NULL DEFAULT 'DRAFT',
    "revision" INTEGER NOT NULL DEFAULT 0,
    "pi_interval_id" UUID,
    "rows" JSONB NOT NULL DEFAULT '[]',
    "result" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "committed_at" TIMESTAMP(3),

    CONSTRAINT "work_item_batches_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "work_item_batches_created_by_id_project_id_status_idx" ON "work_item_batches"("created_by_id", "project_id", "status");

-- CreateIndex
CREATE INDEX "work_item_batches_status_updated_at_idx" ON "work_item_batches"("status", "updated_at");

-- AddForeignKey
ALTER TABLE "work_item_batches" ADD CONSTRAINT "work_item_batches_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "work_item_batches" ADD CONSTRAINT "work_item_batches_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "work_item_batches" ADD CONSTRAINT "work_item_batches_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
