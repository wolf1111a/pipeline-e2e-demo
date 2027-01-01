-- old-version: breaks
BEGIN;

ALTER TABLE "Note" DROP COLUMN "author";

COMMIT;
