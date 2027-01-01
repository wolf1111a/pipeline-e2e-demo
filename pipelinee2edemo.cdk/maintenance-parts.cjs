const cdk = require("aws-cdk-lib");
const apigateway = require("aws-cdk-lib/aws-apigatewayv2");
const { HttpLambdaIntegration } = require("aws-cdk-lib/aws-apigatewayv2-integrations");
const cloudwatch = require("aws-cdk-lib/aws-cloudwatch");
const { SnsAction } = require("aws-cdk-lib/aws-cloudwatch-actions");
const dynamodb = require("aws-cdk-lib/aws-dynamodb");
const lambda = require("aws-cdk-lib/aws-lambda");
const { SqsEventSource } = require("aws-cdk-lib/aws-lambda-event-sources");
const logs = require("aws-cdk-lib/aws-logs");
const scheduler = require("aws-cdk-lib/aws-scheduler");
const { LambdaInvoke } = require("aws-cdk-lib/aws-scheduler-targets");
const sns = require("aws-cdk-lib/aws-sns");
const sqs = require("aws-cdk-lib/aws-sqs");

/**
 * One of each part that the maintenance page has to pause. Nothing here works by itself: the schedule and the queue's
 * trigger are off. A test switches them on as its first step and off as its last.
 */
function addMaintenanceParts(stack, { apiFunction, code, prefix }) {
  const table = new dynamodb.Table(stack, "WritesTable", {
    // Anyone who finds the address can write, so AWS refuses more than a test needs.
    billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
    maxReadRequestUnits: 10,
    maxWriteRequestUnits: 10,
    partitionKey: { name: "id", type: dynamodb.AttributeType.STRING },
    removalPolicy: cdk.RemovalPolicy.DESTROY,
    tableName: `${prefix}-writes`,
    timeToLiveAttribute: "expiresAt",
  });
  const queue = new sqs.Queue(stack, "Queue", {
    deadLetterQueue: {
      maxReceiveCount: 3,
      queue: new sqs.Queue(stack, "FailedQueue", { queueName: `${prefix}-failed` }),
    },
    queueName: `${prefix}-queue`,
    visibilityTimeout: cdk.Duration.seconds(60),
  });

  const addFunction = (id, name, options) => {
    const functionName = `${prefix}-${name}`;
    return new lambda.Function(stack, id, {
      memorySize: 256,
      code,
      environment: { TABLE_NAME: table.tableName },
      functionName,
      logGroup: new logs.LogGroup(stack, `${id}Logs`, {
        logGroupName: `/aws/lambda/${functionName}`,
        removalPolicy: cdk.RemovalPolicy.DESTROY,
        retention: logs.RetentionDays.ONE_WEEK,
      }),
      runtime: lambda.Runtime.NODEJS_22_X,
      ...options,
    });
  };
  // The API and the schedule start it, and neither waits for it.
  const helper = addFunction("HelperFunction", "helper", {
    handler: "index.helper",
    memorySize: 128,
    timeout: cdk.Duration.seconds(30),
  });
  // The function with its own limit.
  const worker = addFunction("WorkerFunction", "worker", {
    handler: "index.worker",
    reservedConcurrentExecutions: 2,
    timeout: cdk.Duration.seconds(10),
  });
  worker.addEventSource(new SqsEventSource(queue, { batchSize: 1, enabled: false }));

  apiFunction.addEnvironment("HELPER_FUNCTION_NAME", helper.functionName);
  apiFunction.addEnvironment("QUEUE_URL", queue.queueUrl);
  apiFunction.addEnvironment("TABLE_NAME", table.tableName);
  helper.grantInvoke(apiFunction);
  queue.grantSendMessages(apiFunction);
  table.grant(apiFunction, "dynamodb:GetItem", "dynamodb:PutItem");
  table.grant(helper, "dynamodb:PutItem");
  table.grant(worker, "dynamodb:PutItem");

  const api = new apigateway.HttpApi(stack, "HttpApi", {
    apiName: `${prefix}-api`,
    createDefaultStage: false,
  });
  const integration = new HttpLambdaIntegration("ApiIntegration", apiFunction);
  const routes = [["GET", "/"], ["GET", "/writes/{id}"], ["POST", "/writes"], ["POST", "/work"], ["POST", "/messages"],
    ["POST", "/files"], ["GET", "/files/{id}"], ["DELETE", "/files/{id}"]]
    .flatMap(([method, path]) => api.addRoutes({ integration, methods: [method], path }));
  const stage = new apigateway.HttpStage(stack, "HttpStage", {
    autoDeploy: true,
    httpApi: api,
    stageName: "$default",
    throttle: { burstLimit: 5, rateLimit: 5 },
  });
  // Each of these runs the helper for several seconds, which costs far more than any other call.
  stage.node.defaultChild.routeSettings = { "POST /work": { ThrottlingBurstLimit: 1, ThrottlingRateLimit: 1 } };
  // AWS accepts a limit only for a route that exists.
  stage.node.addDependency(...routes);

  new scheduler.Schedule(stack, "Schedule", {
    enabled: false,
    schedule: scheduler.ScheduleExpression.rate(cdk.Duration.minutes(5)),
    scheduleName: `${prefix}-helper`,
    target: new LambdaInvoke(helper, {
      input: scheduler.ScheduleTargetInput.fromObject({ scheduledTime: scheduler.ContextAttribute.scheduledTime }),
    }),
  });

  // Closing the app makes AWS refuse the API's calls, which raises this alarm. Nobody gets an email until a person
  // subscribes to the topic by hand.
  const topic = new sns.Topic(stack, "AlarmTopic", { topicName: `${prefix}-alarms` });
  new cloudwatch.Alarm(stack, "ApiRefusedAlarm", {
    alarmName: `${prefix}-api-refused`,
    evaluationPeriods: 1,
    metric: apiFunction.metricThrottles({ period: cdk.Duration.minutes(1), statistic: "Sum" }),
    threshold: 1,
    treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
  }).addAlarmAction(new SnsAction(topic));

  new cdk.CfnOutput(stack, "ApiUrl", { value: stage.url });
}

module.exports = { addMaintenanceParts };
