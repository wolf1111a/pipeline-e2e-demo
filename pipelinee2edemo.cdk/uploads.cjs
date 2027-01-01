const cdk = require("aws-cdk-lib");
const iam = require("aws-cdk-lib/aws-iam");
const s3 = require("aws-cdk-lib/aws-s3");

/**
 * Tests the platform's file move plan. uploadsPhase in cdk.json is the release of that plan:
 * 1 knows both places and writes to the old one, 2 writes to the new one, 3 forgets the old one.
 */
function addUploads(stack, { apiFunction, oldBucketName }) {
  const newBucketName = stack.node.tryGetContext("projectStorageBucket");
  if (!newBucketName) throw new Error("projectStorageBucket is missing. The pipeline gives it in Deploy.");
  const phase = Number(stack.node.tryGetContext("uploadsPhase"));
  if (![1, 2, 3].includes(phase)) throw new Error("uploadsPhase must be 1, 2 or 3");

  const folders = [`arn:${cdk.Aws.PARTITION}:s3:::${newBucketName}/files/uploads/*`];
  apiFunction.addEnvironment("PROJECT_STORAGE_BUCKET", newBucketName);
  if (phase < 3) {
    const oldBucket = new s3.Bucket(stack, "OldUploadsBucket", {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      bucketName: oldBucketName,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      // Like a real app's uploads: only a person deletes it.
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });
    folders.push(oldBucket.arnForObjects("uploads/*"));
    apiFunction.addEnvironment("OLD_UPLOADS_BUCKET", oldBucket.bucketName);
    apiFunction.addEnvironment("UPLOADS_WRITE_TO", phase === 1 ? "old" : "new");
  }
  apiFunction.addToRolePolicy(new iam.PolicyStatement({
    actions: ["s3:DeleteObject", "s3:GetObject", "s3:PutObject"],
    resources: folders,
  }));
}

module.exports = { addUploads };
