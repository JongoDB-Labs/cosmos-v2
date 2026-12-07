-- Confirm / Cancel buttons for the assistant's previews of confirm-class calls.
--
-- A preview may be answered by a button only when everything it will do is
-- shown (`clickable`). A Confirm click reserves the row for the run it starts
-- (`approved_message_id`); a Cancel click closes it (`cancelled_at`); a Confirm
-- whose run stops before the change is made closes it as `refused_at`. `bound`
-- holds what the preview resolved and showed (an email's final text) so the
-- executor sends exactly that. Existing rows get `clickable = false`: they
-- stay answerable by a typed reply until they expire.
--
-- `kind` marks the message a button writes ("decision"); typed messages keep
-- null. All columns are nullable or defaulted, so this is additive.

ALTER TABLE "assistant_confirmations"
  ADD COLUMN "clickable" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "bound" JSONB,
  ADD COLUMN "bound_hash" TEXT,
  ADD COLUMN "approved_message_id" UUID,
  ADD COLUMN "approved_at" TIMESTAMP(3),
  ADD COLUMN "cancelled_at" TIMESTAMP(3),
  ADD COLUMN "refused_at" TIMESTAMP(3);

ALTER TABLE "assistant_messages" ADD COLUMN "kind" TEXT;
