import {
  CreateQueueCommand,
  GetQueueAttributesCommand,
  SetQueueAttributesCommand,
  ReceiveMessageCommand,
  SendMessageCommand,
  DeleteMessageCommand,
} from "@aws-sdk/client-sqs";
import { maxReceives, queueUrl, sqs } from "../apps/worker/src/queue.js";

const dlqUrl = process.env.DLQ_URL || "";
if (!process.env.SQS_ENDPOINT && process.env.DEMO_MODE === "true")
  throw new Error("Demo mode requires a local SQS endpoint.");
if (process.argv.includes("--replay")) {
  const { Messages = [] } = await sqs.send(
    new ReceiveMessageCommand({
      QueueUrl: dlqUrl,
      WaitTimeSeconds: 2,
      MaxNumberOfMessages: 10,
    }),
  );
  for (const message of Messages) {
    if (!message.Body || !message.ReceiptHandle) continue;
    await sqs.send(
      new SendMessageCommand({ QueueUrl: queueUrl, MessageBody: message.Body }),
    );
    await sqs.send(
      new DeleteMessageCommand({
        QueueUrl: dlqUrl,
        ReceiptHandle: message.ReceiptHandle,
      }),
    );
  }
  console.log("Replayed", Messages.length, "message(s)");
} else {
  if (process.env.DEMO_MODE !== "true" || !process.env.SQS_ENDPOINT)
    throw new Error("Queue initialization is local only.");
  await sqs.send(new CreateQueueCommand({ QueueName: "refunds-dead" }));
  await sqs.send(
    new CreateQueueCommand({
      QueueName: "refunds",
      Attributes: { VisibilityTimeout: "4" },
    }),
  );
  const { Attributes } = await sqs.send(
    new GetQueueAttributesCommand({
      QueueUrl: dlqUrl,
      AttributeNames: ["QueueArn"],
    }),
  );
  await sqs.send(
    new SetQueueAttributesCommand({
      QueueUrl: queueUrl,
      Attributes: {
        RedrivePolicy: JSON.stringify({
          deadLetterTargetArn: Attributes?.QueueArn,
          maxReceiveCount: maxReceives,
        }),
      },
    }),
  );
  console.log("Local SQS queues ready");
}
sqs.destroy();
