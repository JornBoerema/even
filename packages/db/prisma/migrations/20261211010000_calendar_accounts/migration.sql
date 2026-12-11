-- iCloud accounts connected in Even plannen for their calendars. Apple has no
-- sign-in to send someone to, so the app-specific password is kept, sealed.
CREATE TABLE "calendar_accounts" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "password_sealed" TEXT NOT NULL,
    "home_url" TEXT NOT NULL,
    "addresses" TEXT[],
    "color" INTEGER NOT NULL DEFAULT 0,
    "status" "MailAccountStatus" NOT NULL DEFAULT 'active',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "calendar_accounts_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "calendar_accounts_user_organization_email_unique" ON "calendar_accounts"("user_id", "organization_id", "email");

ALTER TABLE "calendar_accounts" ADD CONSTRAINT "calendar_accounts_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "calendar_accounts" ADD CONSTRAINT "calendar_accounts_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
