-- Calendars kept by Even itself, beside those of Google, Outlook and iCloud.
CREATE TABLE "own_calendars" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "color" TEXT NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "own_calendars_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "own_calendar_events" (
    "id" TEXT NOT NULL,
    "calendar_id" TEXT NOT NULL,
    "ics" TEXT NOT NULL,
    "starts_at" TIMESTAMP(3),
    "ends_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "own_calendar_events_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "own_calendars_user_id_organization_id_idx" ON "own_calendars"("user_id", "organization_id");
CREATE INDEX "own_calendar_events_calendar_id_starts_at_idx" ON "own_calendar_events"("calendar_id", "starts_at");

ALTER TABLE "own_calendars" ADD CONSTRAINT "own_calendars_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "own_calendars" ADD CONSTRAINT "own_calendars_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "own_calendar_events" ADD CONSTRAINT "own_calendar_events_calendar_id_fkey" FOREIGN KEY ("calendar_id") REFERENCES "own_calendars"("id") ON DELETE CASCADE ON UPDATE CASCADE;
