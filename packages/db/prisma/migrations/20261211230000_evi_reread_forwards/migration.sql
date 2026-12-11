-- Forwarded mails were kept for Evi without what they forward. Forgetting their
-- text makes the indexer read them again after the next sync, now whole.
DELETE FROM "mail_texts"
WHERE "message_id" IN (
  SELECT "id" FROM "mail_messages"
  WHERE "subject" ~* '^\s*(fwd?|fw|doorst|wg|tr)\s*:'
);
