-- The screener: mail from someone new waits apart from the inbox until they are
-- let in or blocked. Off for everyone who has an account already.
ALTER TABLE "mail_preferences" ADD COLUMN "screener" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "mail_preferences" ADD COLUMN "screener_since" TIMESTAMP(3);

-- What a user decided about a sender.
CREATE TABLE "mail_sender_rules" (
    "user_id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "decision" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "mail_sender_rules_pkey" PRIMARY KEY ("user_id", "email")
);

ALTER TABLE "mail_sender_rules" ADD CONSTRAINT "mail_sender_rules_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Whether a sender mailed before, looked up per address. Prisma's schema has no
-- way to write an index on an expression, so it only lives here.
CREATE INDEX "mail_messages_account_sender_idx" ON "mail_messages"("account_id", lower("from_email"), "received_at");
