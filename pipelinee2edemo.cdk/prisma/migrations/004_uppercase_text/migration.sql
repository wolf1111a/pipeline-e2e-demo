-- old-version: works
BEGIN;

UPDATE "Note" SET "text" = upper("text");

ALTER TABLE "Missing" ADD COLUMN "never" TEXT;

COMMIT;
