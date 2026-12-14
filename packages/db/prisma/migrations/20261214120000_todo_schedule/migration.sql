-- Due dates, repeating tasks and reminders, on simple lists and boards alike.
ALTER TABLE "todos" ADD COLUMN "due_on" DATE;
ALTER TABLE "todos" ADD COLUMN "repeat" TEXT;
ALTER TABLE "todos" ADD COLUMN "remind_at" TIMESTAMP(3);
ALTER TABLE "todos" ADD COLUMN "remind_user_id" TEXT;
ALTER TABLE "todos" ADD COLUMN "reminded_at" TIMESTAMP(3);
ALTER TABLE "todos" ADD COLUMN "time_zone" TEXT;

CREATE INDEX "todos_reminder_idx" ON "todos"("remind_user_id", "remind_at");
