-- A mailbox can be hidden from the lists without disconnecting it (2026-12-22):
-- it keeps syncing, but its mail stays out of the inbox, the counts and the
-- notifications.
ALTER TABLE "mail_connections" ADD COLUMN "hidden" BOOLEAN NOT NULL DEFAULT false;
