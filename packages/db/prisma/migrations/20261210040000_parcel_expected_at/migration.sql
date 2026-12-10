-- The day a parcel is expected, as its mail says: after it, quiet means most likely arrived.
ALTER TABLE "mail_shipments" ADD COLUMN "expected_at" TIMESTAMP(3);
