-- old-version: works
BEGIN;

ALTER TABLE "Note" ADD COLUMN "mood" TEXT;

ALTER TABLE "Missing" ADD COLUMN "never" TEXT;

COMMIT;
