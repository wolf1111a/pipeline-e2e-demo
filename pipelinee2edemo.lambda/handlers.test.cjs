const assert = require("node:assert/strict");
const { beforeEach, test } = require("node:test");
const { createHandlers } = require("./index.js");

let calls;
let saved;
const { handler, helper, worker } = createHandlers(() => ({
  find: async (id) => saved[id],
  save: async (item) => { calls.push(["save", item]); },
  sendMessage: async (id) => { calls.push(["message", id]); },
  startHelper: async (id) => { calls.push(["helper", id]); },
  wait: async (seconds) => { calls.push(["wait", seconds]); },
}));
const post = (routeKey, body) => handler({ body: JSON.stringify(body), routeKey });

beforeEach(() => {
  calls = [];
  saved = {};
});

test("a write is saved before the answer", async () => {
  assert.equal((await post("POST /writes", { id: "write-1" })).statusCode, 201);
  assert.deepEqual(calls, [["save", { attempt: 1, id: "write-1", kind: "write" }]]);
});

test("work and messages are handed on", async () => {
  assert.equal((await post("POST /work", { id: "work-1" })).statusCode, 202);
  assert.equal((await post("POST /messages", { id: "message-1" })).statusCode, 202);
  assert.deepEqual(calls, [["helper", "work-1"], ["message", "message-1"]]);
});

test("anything but a plain ID is refused", async () => {
  for (const body of [{}, { id: 7 }, { id: "Free text!" }, { id: "a".repeat(65) }]) {
    assert.equal((await post("POST /writes", body)).statusCode, 400);
  }
  assert.equal((await handler({ body: "{", routeKey: "POST /writes" })).statusCode, 400);
  assert.equal((await handler({ routeKey: "POST /writes" })).statusCode, 400);
  assert.deepEqual(calls, []);
});

test("a saved write can be read back", async () => {
  const read = (id) => handler({ pathParameters: { id }, routeKey: "GET /writes/{id}" });
  saved["write-1"] = { attempt: { N: "1" }, kind: { S: "write" }, savedAt: { S: "2026-01-01T00:00:00.000Z" } };
  assert.deepEqual(JSON.parse((await read("write-1")).body), {
    attempt: 1, id: "write-1", kind: "write", savedAt: "2026-01-01T00:00:00.000Z",
  });
  assert.equal((await read("write-2")).statusCode, 404);
});

test("the helper takes time and then saves", async () => {
  await helper({ id: "work-1" });
  await helper({ scheduledTime: "2026-01-01T00:05:00Z" });
  assert.deepEqual(calls, [
    ["wait", 5], ["save", { attempt: 1, id: "work-1", kind: "work" }],
    ["wait", 5], ["save", { attempt: 1, id: "schedule-20260101000500", kind: "schedule" }],
  ]);
});

test("the worker saves the number of attempts", async () => {
  await worker({ Records: [{ attributes: { ApproximateReceiveCount: "2" }, body: "{\"id\":\"message-1\"}" }] });
  assert.deepEqual(calls, [["save", { attempt: 2, id: "message-1", kind: "message" }]]);
});
