-- Shared mailboxes (read through someone's own sign-in) and split-off addresses
-- (mail a mailbox received on a group or alias address, shown as its own mailbox).
ALTER TABLE "mail_accounts" ADD COLUMN "mailbox" TEXT;
ALTER TABLE "mail_accounts" ADD COLUMN "parent_id" TEXT;
ALTER TABLE "mail_accounts"
  ADD CONSTRAINT "mail_accounts_parent_id_fkey" FOREIGN KEY ("parent_id") REFERENCES "mail_accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;
CREATE INDEX "mail_accounts_parent_id_idx" ON "mail_accounts"("parent_id");

ALTER TABLE "mail_oauth_states" ADD COLUMN "shared_mailbox" TEXT;
