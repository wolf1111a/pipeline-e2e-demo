-- old-version: breaks
BEGIN;

ALTER TABLE "Note" DROP COLUMN "place";

COMMIT;
