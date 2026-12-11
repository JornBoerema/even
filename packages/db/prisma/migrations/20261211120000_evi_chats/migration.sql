-- Conversations with Evi, the assistant, and their messages.
CREATE TABLE "evi_chats" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "evi_chats_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "evi_messages" (
    "id" TEXT NOT NULL,
    "chat_id" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "evi_messages_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "evi_chats_user_updated_idx" ON "evi_chats"("user_id", "updated_at");
CREATE INDEX "evi_messages_chat_created_idx" ON "evi_messages"("chat_id", "created_at");

ALTER TABLE "evi_chats" ADD CONSTRAINT "evi_chats_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "evi_messages" ADD CONSTRAINT "evi_messages_chat_id_fkey" FOREIGN KEY ("chat_id") REFERENCES "evi_chats"("id") ON DELETE CASCADE ON UPDATE CASCADE;
