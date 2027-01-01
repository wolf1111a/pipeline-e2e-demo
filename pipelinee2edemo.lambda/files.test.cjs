const assert = require("node:assert/strict");
const { beforeEach, test } = require("node:test");
const { createFiles, placesFrom } = require("./files.js");

const names = { OLD_UPLOADS_BUCKET: "old-bucket", PROJECT_STORAGE_BUCKET: "new-bucket" };
const phase = { 1: { ...names, UPLOADS_WRITE_TO: "old" }, 2: { ...names, UPLOADS_WRITE_TO: "new" }, 3: { PROJECT_STORAGE_BUCKET: "new-bucket" } };
const failed = (httpStatusCode) => Object.assign(new Error("S3"), { $metadata: { httpStatusCode } });
let calls;
let gone;
let logged;
let store;
const filesIn = (number) => createFiles({
  log: (line) => logged.push(JSON.parse(line).id),
  places: placesFrom(phase[number]),
  send: async (action, { bucket, prefix }, id, text) => {
    calls.push([action, bucket]);
    if (gone.has(bucket)) throw failed(404);
    const key = `${bucket}/${prefix}${id}`;
    if (action === "put") store.set(key, text);
    if (action === "delete") store.delete(key);
    if (action === "get") {
      if (!store.has(key)) throw failed(403);
      return store.get(key);
    }
  },
});

beforeEach(() => { calls = []; gone = new Set(); logged = []; store = new Map(); });

test("releases 1 and 2 find each other's files", async () => {
  assert.equal(await filesIn(1).write("a", "1"), "old");
  assert.equal(await filesIn(2).write("b", "2"), "new");
  assert.deepEqual([...store.keys()], ["old-bucket/uploads/a", "new-bucket/files/uploads/b"]);
  for (const number of [1, 2]) {
    assert.equal((await filesIn(number).read("a")).text, "1");
    assert.equal((await filesIn(number).read("b")).text, "2");
  }
  assert.deepEqual(logged, ["b", "a"]);
  assert.equal(await filesIn(2).read("c"), undefined);
});

test("a delete goes to the old place first, then to the new one", async () => {
  for (const number of [1, 2]) {
    calls = [];
    await filesIn(number).remove("a");
    assert.deepEqual(calls, [["delete", "old-bucket"], ["delete", "new-bucket"]]);
  }
});

test("release 2 works without the old bucket", async () => {
  gone.add("old-bucket");
  await filesIn(2).write("a", "1");
  assert.equal((await filesIn(2).read("a")).place, "new");
  assert.equal(await filesIn(2).read("b"), undefined);
  await filesIn(2).remove("a");
  assert.equal(store.size, 0);
});

test("release 3 knows only the new place", async () => {
  await filesIn(3).write("a", "1");
  await filesIn(3).remove("a");
  assert.deepEqual(calls, [["put", "new-bucket"], ["delete", "new-bucket"]]);
});

test("any other error stays an error", async () => {
  const broken = (code) => createFiles({ places: placesFrom(phase[1]), send: async () => { throw failed(code); } });
  await assert.rejects(broken(500).read("a"));
  await assert.rejects(broken(403).remove("a"));
  await assert.rejects(broken(500).remove("a"));
});
