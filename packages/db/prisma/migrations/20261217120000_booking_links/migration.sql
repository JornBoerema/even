-- Booking links of Even plannen: a page where someone else picks a time, and the appointments made on it.
CREATE TABLE "booking_links" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "duration" INTEGER NOT NULL,
    "hours" JSONB NOT NULL,
    "time_zone" TEXT NOT NULL,
    "buffer" INTEGER NOT NULL DEFAULT 0,
    "notice_hours" INTEGER NOT NULL DEFAULT 4,
    "days_ahead" INTEGER NOT NULL DEFAULT 30,
    "location" TEXT NOT NULL DEFAULT '',
    "account_id" TEXT NOT NULL,
    "calendar_id" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "language" TEXT NOT NULL DEFAULT 'nl',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "booking_links_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "bookings" (
    "id" TEXT NOT NULL,
    "link_id" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "starts_at" TIMESTAMP(3) NOT NULL,
    "ends_at" TIMESTAMP(3) NOT NULL,
    "guest_name" TEXT NOT NULL,
    "guest_email" TEXT NOT NULL,
    "note" TEXT NOT NULL DEFAULT '',
    "guest_time_zone" TEXT NOT NULL,
    "language" TEXT NOT NULL,
    "account_id" TEXT NOT NULL,
    "calendar_id" TEXT NOT NULL,
    "event_id" TEXT,
    "canceled_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "bookings_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "booking_links_slug_key" ON "booking_links"("slug");
CREATE INDEX "booking_links_user_id_organization_id_idx" ON "booking_links"("user_id", "organization_id");
CREATE UNIQUE INDEX "bookings_token_key" ON "bookings"("token");
CREATE INDEX "bookings_link_id_starts_at_idx" ON "bookings"("link_id", "starts_at");
-- Two people taking the same time at once: the second insert fails. A canceled one frees its time.
CREATE UNIQUE INDEX "bookings_link_id_starts_at_live_key" ON "bookings"("link_id", "starts_at") WHERE "canceled_at" IS NULL;

ALTER TABLE "booking_links" ADD CONSTRAINT "booking_links_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "booking_links" ADD CONSTRAINT "booking_links_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_link_id_fkey" FOREIGN KEY ("link_id") REFERENCES "booking_links"("id") ON DELETE CASCADE ON UPDATE CASCADE;
