-- Mail drafts become one kind of widget among others (tasks, notes, calendar).
ALTER TABLE "evi_messages" RENAME COLUMN "drafts" TO "widgets";
UPDATE "evi_messages"
SET "widgets" = (SELECT jsonb_agg(item || '{"kind":"mail"}'::jsonb) FROM jsonb_array_elements("widgets") AS item)
WHERE "widgets" IS NOT NULL AND jsonb_typeof("widgets") = 'array';
