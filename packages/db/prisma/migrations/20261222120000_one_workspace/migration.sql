-- Even is one person's app (2026-12-22): every user keeps only their personal
-- organization. Whatever lived in another organization moves into the personal
-- organization of its owner: lists, board statuses, projects, and the owner's
-- own mailboxes, calendars and booking links. Then the other organizations go.
-- The tables stay for now (the previous API release still reads them).

-- An owner without a personal organization gets their oldest one as it.
UPDATE "organizations" SET "personal" = true
WHERE "id" IN (
  SELECT DISTINCT ON (m."user_id") m."organization_id"
  FROM "members" m
  JOIN "organizations" o ON o."id" = m."organization_id"
  WHERE m."role" = 'owner' AND NOT o."personal"
    AND NOT EXISTS (
      SELECT 1 FROM "members" pm JOIN "organizations" po ON po."id" = pm."organization_id"
      WHERE pm."user_id" = m."user_id" AND po."personal"
    )
  ORDER BY m."user_id", o."created_at", o."id"
);

-- Each other organization, its first owner, and that owner's personal organization;
-- `rank` keeps the organizations' order when their lists line up behind each other.
CREATE TEMP TABLE "org_fold" AS
SELECT o."id" AS "from_id", owner."user_id" AS "owner_id", personal."organization_id" AS "to_id",
  row_number() OVER (ORDER BY o."created_at", o."id") AS "rank"
FROM "organizations" o
JOIN LATERAL (
  SELECT m."user_id" FROM "members" m
  WHERE m."organization_id" = o."id" AND m."role" = 'owner'
  ORDER BY m."created_at", m."id" LIMIT 1
) owner ON true
JOIN LATERAL (
  SELECT pm."organization_id" FROM "members" pm
  JOIN "organizations" po ON po."id" = pm."organization_id"
  WHERE pm."user_id" = owner."user_id" AND po."personal"
  ORDER BY po."created_at", po."id" LIMIT 1
) personal ON true
WHERE NOT o."personal";

-- Board statuses: one with the same name and kind already there takes over its tasks.
CREATE TEMP TABLE "status_fold" AS
SELECT s."id" AS "from_id", (
  SELECT t."id" FROM "workspace_statuses" t
  WHERE t."workspace_id" = f."to_id" AND t."category" = s."category" AND lower(t."name") = lower(s."name")
  ORDER BY t."position", t."id" LIMIT 1
) AS "to_id"
FROM "workspace_statuses" s
JOIN "org_fold" f ON f."from_id" = s."workspace_id";

UPDATE "todos" t SET "status_id" = sf."to_id"
FROM "status_fold" sf WHERE t."status_id" = sf."from_id" AND sf."to_id" IS NOT NULL;

DELETE FROM "workspace_statuses" WHERE "id" IN (SELECT "from_id" FROM "status_fold" WHERE "to_id" IS NOT NULL);

-- What moves goes after what is there already, one organization after the other,
-- and every order is numbered again from 0.
UPDATE "workspace_statuses" s SET "workspace_id" = f."to_id", "position" = s."position" + 100000 * f."rank"
FROM "org_fold" f WHERE s."workspace_id" = f."from_id";
UPDATE "projects" p SET "workspace_id" = f."to_id", "position" = p."position" + 100000 * f."rank"
FROM "org_fold" f WHERE p."workspace_id" = f."from_id";
UPDATE "lists" l SET "workspace_id" = f."to_id", "position" = l."position" + 100000 * f."rank"
FROM "org_fold" f WHERE l."workspace_id" = f."from_id";

UPDATE "workspace_statuses" s SET "position" = n."position"
FROM (
  SELECT "id", row_number() OVER (PARTITION BY "workspace_id" ORDER BY "position", "created_at", "id") - 1 AS "position"
  FROM "workspace_statuses" WHERE "workspace_id" IN (SELECT "to_id" FROM "org_fold")
) n WHERE s."id" = n."id";
UPDATE "projects" p SET "position" = n."position"
FROM (
  SELECT "id", row_number() OVER (PARTITION BY "workspace_id" ORDER BY "position", "created_at", "id") - 1 AS "position"
  FROM "projects" WHERE "workspace_id" IN (SELECT "to_id" FROM "org_fold")
) n WHERE p."id" = n."id";
UPDATE "lists" l SET "position" = n."position"
FROM (
  SELECT "id", row_number() OVER (PARTITION BY "workspace_id", "kind" ORDER BY "position", "created_at", "id") - 1 AS "position"
  FROM "lists" WHERE "workspace_id" IN (SELECT "to_id" FROM "org_fold")
) n WHERE l."id" = n."id";

-- The owner's mailboxes: one already in their personal organization stays as it is.
DELETE FROM "mail_connections" c
USING "org_fold" f
WHERE c."organization_id" = f."from_id" AND c."user_id" = f."owner_id"
  AND EXISTS (
    SELECT 1 FROM "mail_connections" x
    WHERE x."account_id" = c."account_id" AND x."user_id" = c."user_id" AND x."organization_id" = f."to_id"
  );
UPDATE "mail_connections" c SET "organization_id" = f."to_id"
FROM "org_fold" f WHERE c."organization_id" = f."from_id" AND c."user_id" = f."owner_id";

DELETE FROM "calendar_accounts" c
USING "org_fold" f
WHERE c."organization_id" = f."from_id" AND c."user_id" = f."owner_id"
  AND EXISTS (
    SELECT 1 FROM "calendar_accounts" x
    WHERE x."user_id" = c."user_id" AND x."email" = c."email" AND x."organization_id" = f."to_id"
  );
UPDATE "calendar_accounts" c SET "organization_id" = f."to_id"
FROM "org_fold" f WHERE c."organization_id" = f."from_id" AND c."user_id" = f."owner_id";

UPDATE "own_calendars" c SET "organization_id" = f."to_id"
FROM "org_fold" f WHERE c."organization_id" = f."from_id" AND c."user_id" = f."owner_id";

UPDATE "booking_links" b SET "organization_id" = f."to_id"
FROM "org_fold" f WHERE b."organization_id" = f."from_id" AND b."user_id" = f."owner_id";

-- A connect flow started in an organization that goes ends in the personal one.
UPDATE "mail_oauth_states" SET "organization_id" = NULL
WHERE "organization_id" IN (SELECT "id" FROM "organizations" WHERE NOT "personal");

-- Nothing picks an organization any more.
UPDATE "session" SET "active_organization_id" = NULL WHERE "active_organization_id" IS NOT NULL;

-- The rest of the other organizations (other members' mailboxes there, invitations) goes with them.
DELETE FROM "organizations" WHERE NOT "personal";
DELETE FROM "invitations";

DROP TABLE "org_fold";
DROP TABLE "status_fold";
