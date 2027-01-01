const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { mkdtempSync, readFileSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const path = require("node:path");
const { after, test } = require("node:test");

const directories = [];
after(() => directories.forEach((directory) => rmSync(directory, { force: true, recursive: true })));

function synthesize(environmentName) {
  const directory = mkdtempSync(path.join(tmpdir(), "demo-cdk-"));
  directories.push(directory);
  execFileSync(process.execPath, ["app.cjs"], {
    cwd: __dirname,
    env: {
      ...process.env,
      CDK_CONTEXT_JSON: JSON.stringify({ ...require("./cdk.json").context, environmentName }),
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

test("prod gets none of it", () => {
  for (const type of [
    "AWS::ApiGatewayV2::Api", "AWS::CloudWatch::Alarm", "AWS::DynamoDB::Table", "AWS::Scheduler::Schedule", "AWS::SQS::Queue",
  ]) {
    assert.equal(prod(type).length, 0, type);
  }
  assert.equal(prod("AWS::CloudFront::Distribution")[0].DistributionConfig.CustomErrorResponses, undefined);
});
