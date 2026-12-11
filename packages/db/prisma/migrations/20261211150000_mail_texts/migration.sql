-- Evi reads mail: per mailbox, when allowed, every message's text is kept,
-- searchable by meaning (pgvector) and by word (full-text search).
CREATE EXTENSION IF NOT EXISTS vector;

ALTER TABLE "mail_accounts" ADD COLUMN "evi_index" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "mail_texts" (
    "message_id" TEXT NOT NULL,
    "account_id" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "embedding" halfvec(1024),
    "tsv" tsvector GENERATED ALWAYS AS (to_tsvector('simple', "content")) STORED,
    "indexed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "mail_texts_pkey" PRIMARY KEY ("message_id")
);

CREATE INDEX "mail_texts_account_idx" ON "mail_texts"("account_id");
CREATE INDEX "mail_texts_tsv_idx" ON "mail_texts" USING GIN ("tsv");
CREATE INDEX "mail_texts_embedding_idx" ON "mail_texts" USING hnsw ("embedding" halfvec_cosine_ops);

ALTER TABLE "mail_texts" ADD CONSTRAINT "mail_texts_message_id_fkey" FOREIGN KEY ("message_id") REFERENCES "mail_messages"("id") ON DELETE CASCADE ON UPDATE CASCADE;
