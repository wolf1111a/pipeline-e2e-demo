-- old-version: works
BEGIN;

UPDATE "Note" SET "text" = upper("text");

COMMIT;
