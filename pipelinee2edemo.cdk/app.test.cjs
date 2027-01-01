const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { mkdtempSync, readFileSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const path = require("node:path");
const { after, test } = require("node:test");

const directories = [];
after(() => directories.forEach((directory) => rmSync(directory, { force: true, recursive: true })));

function synthesize(environmentName, context = { projectStorageBucket: "new-bucket" }) {
  const directory = mkdtempSync(path.join(tmpdir(), "demo-cdk-"));
  directories.push(directory);
  execFileSync(process.execPath, ["app.cjs"], {
    cwd: __dirname,
    env: {
      ...process.env,
      CDK_CONTEXT_JSON: JSON.stringify({ ...require("./cdk.json").context, environmentName, ...context }),
      CDK_DEFAULT_ACCOUNT: "111122223333",
      CDK_DEFAULT_REGION: "us-east-1",
      CDK_OUTDIR: directory,
      PIPELINE_COMMIT_ID: "test",
      PIPELINE_PROJECT_KEY: "pipeline-e2e-demo",
    },
  });
  const resources = (name) => Object.entries(
    JSON.parse(readFileSync(path.join(directory, `${name}.template.json`), "utf8")).Resources,
  ).map(([id, resource]) => ({ ...resource, id }));
  const all = [...resources("PipelineE2EDemoCore"), ...resources("PipelineE2EDemoWeb")];
  const propertiesOf = (type) => all.filter((resource) => resource.Type === type).map((resource) => resource.Properties);
  return Object.assign(propertiesOf, { resources: all });
}

const beta = synthesize("beta");
const prod = synthesize("prod");

test("nothing in beta works by itself", () => {
  assert.deepEqual(beta("AWS::Scheduler::Schedule").map((schedule) => schedule.State), ["DISABLED"]);
  assert.deepEqual(beta("AWS::Lambda::EventSourceMapping").map((trigger) => trigger.Enabled), [false]);
  assert.equal(beta("AWS::Events::Rule").length, 0);
  assert.equal(beta("AWS::SNS::Subscription").length, 0);
});

test("the open address accepts only a few requests", () => {
  const [stage] = beta("AWS::ApiGatewayV2::Stage");
  assert.deepEqual(stage.DefaultRouteSettings, { ThrottlingBurstLimit: 5, ThrottlingRateLimit: 5 });
  assert.deepEqual(stage.RouteSettings, { "POST /work": { ThrottlingBurstLimit: 1, ThrottlingRateLimit: 1 } });
  const helper = beta("AWS::Lambda::Function").find((fn) => fn.FunctionName === "pipeline-e2e-demo-beta-helper");
  assert.equal(helper.MemorySize, 128);
  const [table] = beta("AWS::DynamoDB::Table");
  assert.deepEqual(table.OnDemandThroughput, { MaxReadRequestUnits: 10, MaxWriteRequestUnits: 10 });
  assert.equal(table.TimeToLiveSpecification.AttributeName, "expiresAt");
});

test("AWS makes the routes before the limit for one of them", () => {
  const [stage] = beta.resources.filter((resource) => resource.Type === "AWS::ApiGatewayV2::Stage");
  const routes = beta.resources.filter((resource) => resource.Type === "AWS::ApiGatewayV2::Route");
  const work = routes.find((route) => route.Properties.RouteKey === "POST /work");
  assert.ok(stage.DependsOn.includes(work.id));
});

test("only the worker has a limit of its own", () => {
  const limits = beta("AWS::Lambda::Function")
    .filter((fn) => String(fn.FunctionName).startsWith("pipeline-e2e-demo-beta-"))
    .map((fn) => [fn.FunctionName, fn.ReservedConcurrentExecutions]);
  assert.deepEqual(limits.sort(), [
    ["pipeline-e2e-demo-beta-api", undefined],
    ["pipeline-e2e-demo-beta-helper", undefined],
    ["pipeline-e2e-demo-beta-worker", 2],
  ]);
});

test("every part that maintenance pauses starts with the app's prefix", () => {
  const names = [
    ...beta("AWS::CloudWatch::Alarm").map((alarm) => alarm.AlarmName),
    ...beta("AWS::Scheduler::Schedule").map((schedule) => schedule.Name),
  ];
  assert.equal(names.length, 2);
  for (const name of names) assert.match(name, /^pipeline-e2e-demo-beta-/);
});

test("a deep link shows the start page", () => {
  const [website] = beta("AWS::CloudFront::Distribution");
  assert.deepEqual(
    website.DistributionConfig.CustomErrorResponses.map((answer) => [answer.ErrorCode, answer.ResponseCode, answer.ResponsePagePath]),
    [[403, 200, "/index.html"], [404, 200, "/index.html"]],
  );
});

const withPhase = (uploadsPhase) => synthesize("beta", { projectStorageBucket: "new-bucket", uploadsPhase });
const apiVariables = (app) => app("AWS::Lambda::Function")
  .find((fn) => fn.FunctionName === "pipeline-e2e-demo-beta-api").Environment.Variables;

test("each release of the file move uses the right places", () => {
  for (const [phase, writeTo, buckets] of [[1, "old", 1], [2, "new", 1], [3, undefined, 0]]) {
    const app = withPhase(phase);
    const variables = apiVariables(app);
    assert.equal(variables.PROJECT_STORAGE_BUCKET, "new-bucket");
    assert.equal(variables.UPLOADS_WRITE_TO, writeTo);
    assert.equal(Boolean(variables.OLD_UPLOADS_BUCKET), phase !== 3);
    const old = app.resources.filter((resource) => resource.Properties?.BucketName === "pipeline-e2e-demo-beta-uploads-111122223333");
    assert.equal(old.length, buckets);
    for (const bucket of old) assert.equal(bucket.DeletionPolicy, "Retain");
  }
});

test("the app can reach only its files in the new bucket, and never list them", () => {
  const statements = withPhase(2)("AWS::IAM::Policy").flatMap((policy) => policy.PolicyDocument.Statement)
    .filter((statement) => [statement.Action].flat().some((action) => action.startsWith("s3:")));
  const atNew = statements.filter((statement) => JSON.stringify(statement.Resource).includes("new-bucket"));
  assert.equal(atNew.length, 1);
  assert.match(JSON.stringify(atNew[0].Resource), /new-bucket\/files\/uploads\/\*/);
  assert.ok(!statements.some((statement) => JSON.stringify(statement.Action).match(/List|s3:\*/)
    && JSON.stringify(statement.Resource).match(/new-bucket|Uploads/)));
});

test("beta stops without the new bucket's name", () => {
  assert.throws(() => synthesize("beta", {}));
});

test("prod gets none of it", () => {
  for (const type of [
    "AWS::ApiGatewayV2::Api", "AWS::CloudWatch::Alarm", "AWS::DynamoDB::Table", "AWS::Scheduler::Schedule", "AWS::SQS::Queue",
  ]) {
    assert.equal(prod(type).length, 0, type);
  }
  assert.equal(prod("AWS::CloudFront::Distribution")[0].DistributionConfig.CustomErrorResponses, undefined);
});
