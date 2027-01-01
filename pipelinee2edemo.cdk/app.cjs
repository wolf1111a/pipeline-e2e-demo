const cdk = require("aws-cdk-lib");
const { createHash } = require("node:crypto");
const cloudfront = require("aws-cdk-lib/aws-cloudfront");
const origins = require("aws-cdk-lib/aws-cloudfront-origins");
const iam = require("aws-cdk-lib/aws-iam");
const lambda = require("aws-cdk-lib/aws-lambda");
const s3 = require("aws-cdk-lib/aws-s3");
const ssm = require("aws-cdk-lib/aws-ssm");
const cr = require("aws-cdk-lib/custom-resources");
const { addMaintenanceParts } = require("./maintenance-parts.cjs");

const app = new cdk.App();
const environmentName = app.node.tryGetContext("environmentName") || "beta";
if (!/^[a-z][a-z0-9-]{0,30}$/.test(environmentName)) {
  throw new Error("environmentName must be a valid environment ID");
}

const account = process.env.CDK_DEFAULT_ACCOUNT || "516703876684";
const region = process.env.CDK_DEFAULT_REGION || "us-east-1";
const commitId = process.env.PIPELINE_COMMIT_ID || "local";
const projectKey = process.env.PIPELINE_PROJECT_KEY || "pipeline-e2e-demo";
if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(projectKey)) {
  throw new Error("PIPELINE_PROJECT_KEY must be a normalized project key");
}
const resourceNamespace = projectKey === "pipeline-e2e-demo"
  ? projectKey
  : `pe2e-${createHash("sha256")
    .update(projectKey)
    .digest("hex")
    .slice(0, 12)}`;
const prefix = `${resourceNamespace}-${environmentName}`;
const stackPrefix = `${projectKey}-${environmentName}`;
const parameterPrefix = `/${resourceNamespace}/${environmentName}`;
const lambdaArtifactBucketName =
  app.node.tryGetContext("lambdaArtifactBucketName") ||
  `${prefix}-${region}-lambda-artifacts-${account}`;
const lambdaArtifactKey =
  app.node.tryGetContext("lambdaArtifactKey") ||
  `${commitId}/lambda.zip`;

const projectStorageBucket = app.node.tryGetContext("projectStorageBucket");

const coreStack = new cdk.Stack(app, "PipelineE2EDemoCore", {
  env: { account, region },
  stackName: `${stackPrefix}-core`,
});
cdk.Tags.of(coreStack).add("PipelineProjectKey", projectKey);
new ssm.StringParameter(coreStack, "StateParameter", {
  parameterName: `${parameterPrefix}/state`,
  stringValue: commitId,
});
new cdk.CfnOutput(coreStack, "StateParameterName", {
  value: `${parameterPrefix}/state`,
});
const lambdaArtifactBucket = s3.Bucket.fromBucketName(
  coreStack,
  "LambdaArtifactBucket",
  lambdaArtifactBucketName,
);
const functionCode = lambda.Code.fromBucket(
  lambdaArtifactBucket,
  lambdaArtifactKey,
);
// Only prod stays as small as it was. The maintenance tests run in beta.
const hasMaintenanceParts = environmentName !== "prod";
const apiFunction = new lambda.Function(coreStack, "ApiFunction", {
  code: functionCode,
  functionName: `${prefix}-api`,
  handler: "index.handler",
  runtime: lambda.Runtime.NODEJS_22_X,
  // Given by the pipeline in Deploy. The check in Build has no bucket yet.
  ...(projectStorageBucket ? { environment: { PROJECT_STORAGE_BUCKET: projectStorageBucket } } : {}),
  // Its first call loads three AWS clients.
  ...(hasMaintenanceParts ? { memorySize: 256, timeout: cdk.Duration.seconds(10) } : {}),
});
new cdk.CfnOutput(coreStack, "ApiFunctionName", {
  value: apiFunction.functionName,
});
if (hasMaintenanceParts) {
  addMaintenanceParts(coreStack, { apiFunction, code: functionCode, prefix });
}

const webStack = new cdk.Stack(app, "PipelineE2EDemoWeb", {
  env: { account, region },
  stackName: `${stackPrefix}-web`,
});
cdk.Tags.of(webStack).add("PipelineProjectKey", projectKey);
webStack.addDependency(coreStack);

const webBucket = new s3.Bucket(webStack, "WebBucket", {
  autoDeleteObjects: true,
  blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
  bucketName: `${stackPrefix}-web-${account}`,
  encryption: s3.BucketEncryption.S3_MANAGED,
  enforceSSL: true,
  removalPolicy: cdk.RemovalPolicy.DESTROY,
});
const distribution = new cloudfront.Distribution(webStack, "WebDistribution", {
  defaultBehavior: {
    origin: origins.S3BucketOrigin.withOriginAccessControl(webBucket),
    viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
  },
  defaultRootObject: "index.html",
  // Deep links. A file that is missing answers 403, because the bucket may not be listed.
  errorResponses: !hasMaintenanceParts ? undefined : [403, 404].map((httpStatus) => ({
    httpStatus,
    responseHttpStatus: 200,
    responsePagePath: "/index.html",
    ttl: cdk.Duration.seconds(0),
  })),
});

// Kept when the stack is deleted, like a real app's uploads, so that moving prod
// to another AWS account has files to copy.
// Beta has no such bucket, because only prod moves in this test.
// A failed first deploy also keeps it. Delete the empty bucket before the retry,
// because its name is then already taken.
if (environmentName === "prod") {
  const uploadsBucket = new s3.Bucket(webStack, "UploadsBucket", {
    blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
    bucketName: `${stackPrefix}-uploads-${account}`,
    encryption: s3.BucketEncryption.S3_MANAGED,
    enforceSSL: true,
    removalPolicy: cdk.RemovalPolicy.RETAIN,
  });
  new cdk.CfnOutput(webStack, "UploadsBucketName", {
    value: uploadsBucket.bucketName,
  });
}

const runtimeConfig = new cr.AwsCustomResource(webStack, "RuntimeConfig", {
  onCreate: {
    action: "putObject",
    parameters: {
      Body: `window.PIPELINE_E2E_CONFIG = { environmentName: "${environmentName}" };\n`,
      Bucket: webBucket.bucketName,
      CacheControl: "no-store, max-age=0",
      ContentType: "application/javascript; charset=utf-8",
      Key: "config.js",
    },
    physicalResourceId: cr.PhysicalResourceId.of(`${prefix}-runtime-config`),
    service: "S3",
  },
  onUpdate: {
    action: "putObject",
    parameters: {
      Body: `window.PIPELINE_E2E_CONFIG = { environmentName: "${environmentName}" };\n`,
      Bucket: webBucket.bucketName,
      CacheControl: "no-store, max-age=0",
      ContentType: "application/javascript; charset=utf-8",
      Key: "config.js",
    },
    physicalResourceId: cr.PhysicalResourceId.of(`${prefix}-runtime-config`),
    service: "S3",
  },
  policy: cr.AwsCustomResourcePolicy.fromStatements([
    new iam.PolicyStatement({
      actions: ["s3:PutObject"],
      resources: [webBucket.arnForObjects("config.js")],
    }),
  ]),
});
runtimeConfig.node.addDependency(webBucket);

// Add the allow-deploy parameter by hand in every AWS account before its first
// deploy. Without it this fails and the web stack rolls back.
const deployGate = new cr.AwsCustomResource(webStack, "DeployGate", {
  onCreate: {
    action: "getParameter",
    parameters: {
      Name: `${parameterPrefix}/allow-deploy`,
    },
    physicalResourceId: cr.PhysicalResourceId.of(`${prefix}-${commitId}`),
    service: "SSM",
  },
  onUpdate: {
    action: "getParameter",
    parameters: {
      Name: `${parameterPrefix}/allow-deploy`,
    },
    physicalResourceId: cr.PhysicalResourceId.of(`${prefix}-${commitId}`),
    service: "SSM",
  },
  policy: cr.AwsCustomResourcePolicy.fromStatements([
    new iam.PolicyStatement({
      actions: ["ssm:GetParameter"],
      resources: [
        `arn:${cdk.Aws.PARTITION}:ssm:${cdk.Aws.REGION}:${cdk.Aws.ACCOUNT_ID}:parameter${parameterPrefix}/allow-deploy`,
      ],
    }),
  ]),
});
deployGate.node.addDependency(runtimeConfig);

new cdk.CfnOutput(webStack, "FrontendBucketName", {
  value: webBucket.bucketName,
});
new cdk.CfnOutput(webStack, "FrontendDistributionId", {
  value: distribution.distributionId,
});
new cdk.CfnOutput(webStack, "FrontendDomainName", {
  value: distribution.distributionDomainName,
});
new cdk.CfnOutput(webStack, "FrontendUrl", {
  value: `https://${distribution.distributionDomainName}`,
});
