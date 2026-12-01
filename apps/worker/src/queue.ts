import { SQSClient } from "@aws-sdk/client-sqs";

export const sqs = new SQSClient({
  region: process.env.AWS_REGION || "us-east-1",
  endpoint: process.env.SQS_ENDPOINT,
});
export const queueUrl = process.env.QUEUE_URL || "";
export const maxReceives = 3;
