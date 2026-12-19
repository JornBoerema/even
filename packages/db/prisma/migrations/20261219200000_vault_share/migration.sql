-- Share links of Even inloggen: a sealed copy of one login, for whoever has the link.
-- The key is in the link, after the #, and never reaches the API: sealed values and a
-- hash only, as everywhere in the vault (see packages/vault-core).

CREATE TABLE "vault_share" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "vault_id" TEXT NOT NULL,
    "auth_hash" TEXT NOT NULL,
    "data" TEXT NOT NULL,
    "about" TEXT NOT NULL,
    "once" BOOLEAN NOT NULL,
    "opens" INTEGER NOT NULL DEFAULT 0,
    "opened_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "vault_share_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "vault_share_user_idx" ON "vault_share"("user_id");
CREATE INDEX "vault_share_expires_idx" ON "vault_share"("expires_at");

ALTER TABLE "vault_share" ADD CONSTRAINT "vault_share_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "vault_share" ADD CONSTRAINT "vault_share_vault_id_fkey" FOREIGN KEY ("vault_id") REFERENCES "vault"("id") ON DELETE CASCADE ON UPDATE CASCADE;
