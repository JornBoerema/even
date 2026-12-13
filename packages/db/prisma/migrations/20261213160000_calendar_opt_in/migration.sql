-- A mailbox's calendars no longer show by themselves: the person links them in
-- Even plannen. Mailboxes whose calendar access was granted already keep showing.
ALTER TABLE "mail_connections" ADD COLUMN "calendar" BOOLEAN NOT NULL DEFAULT false;

UPDATE "mail_connections" c
SET "calendar" = true
FROM "mail_accounts" a
WHERE a."id" = c."account_id"
  AND a."mailbox" IS NULL
  AND a."parent_id" IS NULL
  AND (
    (a."provider" = 'gmail' AND a."scope" LIKE '%https://www.googleapis.com/auth/calendar.events%'
      AND a."scope" LIKE '%https://www.googleapis.com/auth/calendar.calendarlist.readonly%')
    OR (a."provider" = 'outlook' AND lower(a."scope") LIKE '%calendars.readwrite%')
  );
