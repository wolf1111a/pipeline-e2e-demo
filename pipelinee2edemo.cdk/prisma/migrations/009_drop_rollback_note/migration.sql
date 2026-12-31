-- old-version: breaks
BEGIN;

ALTER TABLE "Note" DROP COLUMN "rollbackNote";

COMMIT;
