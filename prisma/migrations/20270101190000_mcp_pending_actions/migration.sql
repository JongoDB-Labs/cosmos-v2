-- What a connected app asked to do and its person has yet to approve.
--
-- Additive only: one enum type and one table with its index and foreign key.

-- CreateEnum
CREATE TYPE "McpActionStatus" AS ENUM ('PENDING', 'RUNNING', 'DONE', 'FAILED', 'DENIED', 'EXPIRED');

-- CreateTable
CREATE TABLE "mcp_pending_actions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "grant_id" UUID NOT NULL,
    "tool" TEXT NOT NULL,
    "args_enc" TEXT NOT NULL,
    "targets_hash" TEXT NOT NULL,
    "target_count" INTEGER NOT NULL,
    "status" "McpActionStatus" NOT NULL DEFAULT 'PENDING',
    "outcome" JSONB,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "decided_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "mcp_pending_actions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "mcp_pending_actions_grant_id_status_idx" ON "mcp_pending_actions"("grant_id", "status");

-- AddForeignKey
ALTER TABLE "mcp_pending_actions" ADD CONSTRAINT "mcp_pending_actions_grant_id_fkey" FOREIGN KEY ("grant_id") REFERENCES "oauth_grants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
