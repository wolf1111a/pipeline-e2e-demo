-- old-version: breaks
BEGIN;

ALTER TABLE "Note" DROP COLUMN "mood";

COMMIT;
