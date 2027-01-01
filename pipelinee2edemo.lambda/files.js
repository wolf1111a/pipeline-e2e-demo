"use strict";

/**
 * Small files in up to two places, as in the platform's file move plan:
 * the first place is where new files go, the second is only looked at and deleted from.
 * S3 answers 403 for a missing file because the app may not list a bucket, and 404 for a missing bucket.
 */
const isMissing = (error) => [403, 404].includes(error?.$metadata?.httpStatusCode);

function createFiles({ log = console.log, places, send }) {
  const [first] = places;
  return {
    async read(id) {
      for (const place of places) {
        try {
          const text = await send("get", place, id);
          if (place !== first) log(JSON.stringify({ event: "second_place_used", id, place: place.name }));
          return { place: place.name, text };
        } catch (error) {
          if (!isMissing(error)) throw error;
        }
      }
      return undefined;
    },
    /** The old place first, so that a copy made meanwhile cannot bring the file back unseen. */
    async remove(id) {
      for (const place of [...places].sort((a, b) => Number(b.name === "old") - Number(a.name === "old"))) {
        try {
          await send("delete", place, id);
        } catch (error) {
          // Only a missing bucket is fine. A 403 means that the app may not delete, and must be seen.
          if (error?.$metadata?.httpStatusCode !== 404) throw error;
        }
      }
    },
    async write(id, text) {
      await send("put", first, id, text);
      return first.name;
    },
  };
}

function placesFrom({ OLD_UPLOADS_BUCKET, PROJECT_STORAGE_BUCKET, UPLOADS_WRITE_TO }) {
  const fresh = { bucket: PROJECT_STORAGE_BUCKET, name: "new", prefix: "files/uploads/" };
  if (!OLD_UPLOADS_BUCKET) return [fresh];
  const old = { bucket: OLD_UPLOADS_BUCKET, name: "old", prefix: "uploads/" };
  return UPLOADS_WRITE_TO === "new" ? [fresh, old] : [old, fresh];
}

/** The AWS SDK is part of the Lambda runtime, so it is loaded only there. */
function awsFiles() {
  const { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } = require("@aws-sdk/client-s3");
  const client = new S3Client({});
  return createFiles({
    places: placesFrom(process.env),
    send: async (action, place, id, text) => {
      const target = { Bucket: place.bucket, Key: place.prefix + id };
      if (action === "get") return (await client.send(new GetObjectCommand(target))).Body.transformToString();
      if (action === "delete") return client.send(new DeleteObjectCommand(target));
      return client.send(new PutObjectCommand({ ...target, Body: text, ContentType: "text/plain" }));
    },
  });
}

module.exports = { awsFiles, createFiles, placesFrom };
