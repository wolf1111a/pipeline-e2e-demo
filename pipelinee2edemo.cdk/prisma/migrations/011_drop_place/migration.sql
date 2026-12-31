-- old-version: breaks
BEGIN;

ALTER TABLE "Note" DROP COLUMN "place_that_is_missing";

COMMIT;
