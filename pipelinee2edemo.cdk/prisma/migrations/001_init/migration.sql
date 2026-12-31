BEGIN;

CREATE TABLE "Note" (
    "id" SERIAL NOT NULL,
    "text" TEXT NOT NULL,

    CONSTRAINT "Note_pkey" PRIMARY KEY ("id")
);

INSERT INTO "Note" ("text") VALUES ('first'), ('second'), ('third');

COMMIT;
