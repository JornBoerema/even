-- Even inloggen: the password manager. Zero-knowledge: these tables hold sealed
-- values and hashes only (see packages/vault-core).

CREATE TABLE "vault_account" (
    "user_id" TEXT NOT NULL,
    "kdf" JSONB NOT NULL,
    "auth_hash" TEXT NOT NULL,
    "wrapped_account_key" TEXT NOT NULL,
    "recovery_auth_hash" TEXT NOT NULL,
    "recovery_wrapped_account_key" TEXT NOT NULL,
    "wrapped_recovery_key" TEXT NOT NULL,
    "public_key" TEXT NOT NULL,
    "wrapped_private_key" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "vault_account_pkey" PRIMARY KEY ("user_id")
);

CREATE TABLE "vault" (
    "id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "vault_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "vault_member" (
    "vault_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "wrapped_key" TEXT NOT NULL,
    "key_kind" TEXT NOT NULL DEFAULT 'account',
    "role" TEXT NOT NULL DEFAULT 'owner',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "vault_member_pkey" PRIMARY KEY ("vault_id","user_id")
);

CREATE TABLE "vault_item" (
    "id" TEXT NOT NULL,
    "vault_id" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "data" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "vault_item_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "vault_unlock" (
    "session_id" TEXT NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "vault_unlock_pkey" PRIMARY KEY ("session_id")
);

CREATE INDEX "vault_member_user_idx" ON "vault_member"("user_id");
CREATE INDEX "vault_item_vault_idx" ON "vault_item"("vault_id");

ALTER TABLE "vault_account" ADD CONSTRAINT "vault_account_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "vault_member" ADD CONSTRAINT "vault_member_vault_id_fkey" FOREIGN KEY ("vault_id") REFERENCES "vault"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "vault_member" ADD CONSTRAINT "vault_member_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "vault_item" ADD CONSTRAINT "vault_item_vault_id_fkey" FOREIGN KEY ("vault_id") REFERENCES "vault"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "vault_unlock" ADD CONSTRAINT "vault_unlock_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "session"("id") ON DELETE CASCADE ON UPDATE CASCADE;
