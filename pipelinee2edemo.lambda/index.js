// Release test of the platform, 2026-12-31: every step has work to do.
"use strict";

const { setTimeout: wait } = require("node:timers/promises");
const { awsFiles } = require("./files.js");

const oneDaySeconds = 86_400;
const helperSeconds = 5;
const answer = (statusCode, body) => ({ body: JSON.stringify(body), statusCode });

/** The AWS SDK is part of the Lambda runtime, so it is loaded only there. */
function awsTools() {
  const { DynamoDBClient, GetItemCommand, PutItemCommand } = require("@aws-sdk/client-dynamodb");
  const { InvokeCommand, LambdaClient } = require("@aws-sdk/client-lambda");
  const { SendMessageCommand, SQSClient } = require("@aws-sdk/client-sqs");
  const database = new DynamoDBClient({});
  const functions = new LambdaClient({});
  const queue = new SQSClient({});
  const { HELPER_FUNCTION_NAME, QUEUE_URL, TABLE_NAME } = process.env;
  return {
    files: awsFiles(),
    find: async (id) => (await database.send(new GetItemCommand({
      ConsistentRead: true, Key: { id: { S: id } }, TableName: TABLE_NAME,
    }))).Item,
    save: async ({ attempt, id, kind }) => {
      await database.send(new PutItemCommand({
        Item: {
          attempt: { N: String(attempt) },
          expiresAt: { N: String(Math.floor(Date.now() / 1000) + oneDaySeconds) },
          id: { S: id },
          kind: { S: kind },
          savedAt: { S: new Date().toISOString() },
        },
        TableName: TABLE_NAME,
      }));
    },
    sendMessage: (id) => queue.send(new SendMessageCommand({ MessageBody: JSON.stringify({ id }), QueueUrl: QUEUE_URL })),
    startHelper: (id) => functions.send(new InvokeCommand({
      FunctionName: HELPER_FUNCTION_NAME, InvocationType: "Event", Payload: JSON.stringify({ id }),
    })),
    wait: (seconds) => wait(seconds * 1000),
  };
}

let sharedTools;
const defaultTools = () => (sharedTools ??= awsTools());

/** Only an ID is ever saved, so the open address cannot be used to store anything else. */
function requestedId(event) {
  try {
    const raw = event.isBase64Encoded ? Buffer.from(event.body, "base64").toString("utf8") : event.body;
    const id = event.pathParameters?.id ?? JSON.parse(raw).id;
    return typeof id === "string" && /^[a-z0-9-]{1,64}$/.test(id) ? id : undefined;
  } catch {
    return undefined;
  }
}

function createHandlers(getTools = defaultTools) {
  return {
    async handler(event) {
      const route = event?.routeKey;
      if (!route || route === "GET /") return answer(200, { status: "ok" });
      const id = requestedId(event);
      if (!id) return answer(400, { error: "Send an id of small letters, digits and hyphens." });
      const tools = getTools();
      switch (route) {
        case "GET /writes/{id}": {
          const item = await tools.find(id);
          return item
            ? answer(200, { attempt: Number(item.attempt.N), id, kind: item.kind.S, savedAt: item.savedAt.S })
            : answer(404, { error: "Not saved." });
        }
        // The server makes the text, so the open address cannot be used to store anything else.
        case "POST /files": {
          const text = new Date().toISOString();
          return answer(201, { id, place: await tools.files.write(id, text), text });
        }
        case "GET /files/{id}": {
          const file = await tools.files.read(id);
          return file ? answer(200, { id, ...file }) : answer(404, { error: "Not saved." });
        }
        case "DELETE /files/{id}":
          await tools.files.remove(id);
          return answer(200, { id });
        case "POST /writes":
          await tools.save({ attempt: 1, id, kind: "write" });
          return answer(201, { id });
        case "POST /work":
          await tools.startHelper(id);
          return answer(202, { id });
        case "POST /messages":
          await tools.sendMessage(id);
          return answer(202, { id });
        default:
          return answer(404, { error: "Unknown address." });
      }
    },

    /** Takes a few seconds, so that the app can close in the middle of it. */
    async helper(event) {
      const tools = getTools();
      const { id, scheduledTime } = event;
      await tools.wait(helperSeconds);
      await tools.save(scheduledTime
        ? { attempt: 1, id: `schedule-${scheduledTime.replace(/[^0-9]/g, "")}`, kind: "schedule" }
        : { attempt: 1, id, kind: "work" });
    },

    /** Saves how often AWS tried, so that a test sees attempts that were lost while the app was closed. */
    async worker(event) {
      const tools = getTools();
      for (const record of event.Records) {
        const { id } = JSON.parse(record.body);
        await tools.save({ attempt: Number(record.attributes.ApproximateReceiveCount), id, kind: "message" });
      }
    },
  };
}

module.exports = { ...createHandlers(), createHandlers };
