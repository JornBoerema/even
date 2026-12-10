-- A parcel someone marked as arrived by hand: delivered, whatever its mail says.
ALTER TABLE "mail_shipments" ADD COLUMN "marked_delivered_at" TIMESTAMP(3);
