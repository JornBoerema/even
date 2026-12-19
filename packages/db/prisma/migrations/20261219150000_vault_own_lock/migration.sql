-- Even inloggen gets a lock of its own: a vault can open with an e-mail address, the
-- master password and a secret key that only the person's devices hold, without an Even
-- session. Sealed values and hashes only, as before (see packages/vault-core).

ALTER TABLE "vault_account" ADD COLUMN "wrapped_secret_key" TEXT;

CREATE TABLE "vault_session" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "token_hash" TEXT NOT NULL,
    "unlocked_until" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_used_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "vault_session_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "vault_session_token_hash_key" ON "vault_session"("token_hash");
CREATE INDEX "vault_session_user_idx" ON "vault_session"("user_id");

ALTER TABLE "vault_session" ADD CONSTRAINT "vault_session_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;
