-- The Even apps each person takes out of the sidebar's row, the same on every device.
ALTER TABLE "user" ADD COLUMN "unpinned_apps" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
