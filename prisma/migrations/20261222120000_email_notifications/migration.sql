-- Email notifications: an org's switch, each member's choices, the emails
-- waiting to be sent, and the record of sends the hourly cap counts.
-- New tables only; no existing row changes. The switch is off and everyone is
-- opted out, so this sends nothing until an admin and a member turn it on.
-- Everything cascades with its org or person.

-- CreateTable
CREATE TABLE "email_notify_settings" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "org_id" UUID NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "enabled_at" TIMESTAMP(3),
    "enabled_by_id" UUID,
    "public_origin" TEXT,
    "held_until" TIMESTAMP(3),
    "last_sent_at" TIMESTAMP(3),
    "last_error_at" TIMESTAMP(3),
    "last_error_code" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "email_notify_settings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "email_notify_prefs" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "org_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "notify_types" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "type_on_at" JSONB NOT NULL DEFAULT '{}',
    "opted_in_email" TEXT,
    "unsubscribe_key" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "email_notify_prefs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "email_notify_outbox" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "org_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "notification_id" UUID NOT NULL,
    "notified_at" TIMESTAMP(3) NOT NULL,
    "payload" JSONB NOT NULL DEFAULT '{}',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMP(3) NOT NULL,
    "lease_id" UUID,
    "in_flight" BOOLEAN NOT NULL DEFAULT false,
    "uncertain" BOOLEAN NOT NULL DEFAULT false,
    "key_gen" INTEGER NOT NULL DEFAULT 0,
    "sender_version" TEXT,
    "last_error" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "email_notify_outbox_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "email_notify_sends" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "outbox_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "sent_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "email_notify_sends_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "email_notify_settings_org_id_key" ON "email_notify_settings"("org_id");

-- CreateIndex
CREATE UNIQUE INDEX "email_notify_prefs_org_id_user_id_key" ON "email_notify_prefs"("org_id", "user_id");

-- CreateIndex
CREATE UNIQUE INDEX "email_notify_outbox_notification_id_key" ON "email_notify_outbox"("notification_id");

-- CreateIndex
CREATE INDEX "email_notify_outbox_next_attempt_at_idx" ON "email_notify_outbox"("next_attempt_at");

-- CreateIndex
CREATE INDEX "email_notify_outbox_org_id_idx" ON "email_notify_outbox"("org_id");

-- CreateIndex
CREATE INDEX "email_notify_outbox_notified_at_idx" ON "email_notify_outbox"("notified_at");

-- CreateIndex
CREATE UNIQUE INDEX "email_notify_sends_outbox_id_key" ON "email_notify_sends"("outbox_id");

-- CreateIndex
CREATE INDEX "email_notify_sends_user_id_sent_at_idx" ON "email_notify_sends"("user_id", "sent_at");

-- AddForeignKey
ALTER TABLE "email_notify_settings" ADD CONSTRAINT "email_notify_settings_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_notify_settings" ADD CONSTRAINT "email_notify_settings_enabled_by_id_fkey" FOREIGN KEY ("enabled_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_notify_prefs" ADD CONSTRAINT "email_notify_prefs_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_notify_prefs" ADD CONSTRAINT "email_notify_prefs_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_notify_outbox" ADD CONSTRAINT "email_notify_outbox_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_notify_outbox" ADD CONSTRAINT "email_notify_outbox_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_notify_sends" ADD CONSTRAINT "email_notify_sends_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

