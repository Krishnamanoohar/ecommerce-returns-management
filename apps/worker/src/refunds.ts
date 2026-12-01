import {
  DeleteMessageCommand,
  ReceiveMessageCommand,
  SendMessageCommand,
} from "@aws-sdk/client-sqs";
import { Pool } from "pg";
import { z } from "zod";
import { audit, log, transaction } from "../../api/src/db.js";
import { maxReceives, queueUrl, sqs } from "./queue.js";

export const workerDb = new Pool({
  connectionString: process.env.WORKER_DATABASE_URL,
});
const jobSchema = z.object({
  store: z.string().min(1),
  returnId: z.string().uuid(),
});
type Job = z.infer<typeof jobSchema>;
type Hooks = { afterAccept?: () => void; failProvider?: boolean };

export async function relay() {
  return transaction(workerDb, null, async (db) => {
    const {
      rows: [job],
    } =
      await db.query<Job>(`SELECT store_id AS store,return_id AS "returnId" FROM outbox
      WHERE published_at IS NULL ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED`);
    if (!job) return false;
    await sqs.send(
      new SendMessageCommand({
        QueueUrl: queueUrl,
        MessageBody: JSON.stringify(job),
      }),
      { abortSignal: AbortSignal.timeout(5000) },
    );
    await db.query(
      "UPDATE outbox SET published_at=now() WHERE store_id=$1 AND return_id=$2",
      [job.store, job.returnId],
    );
    log("outbox_published", job);
    return true;
  });
}
export async function refund(job: Job, hooks: Hooks = {}) {
  const args = [job.store, job.returnId];
  const {
    rows: [record],
  } = await workerDb.query(
    `SELECT r.amount,r.currency,r.refund_state FROM returns r JOIN outbox o
    ON (r.store_id,r.id)=(o.store_id,o.return_id) WHERE r.store_id=$1 AND r.id=$2 AND r.state='received'`,
    args,
  );
  if (!record || record.refund_state === "completed") return;
  if (hooks.failProvider) throw new Error("Simulated provider unavailable");
  // This write is the simulator's durable acceptance boundary, separate from local completion.
  await workerDb.query(
    `INSERT INTO provider_refunds(store_id,return_id,amount,currency)
    VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`,
    [...args, record.amount, record.currency],
  );
  const {
    rows: [provider],
  } = await workerDb.query(
    "SELECT provider_ref FROM provider_refunds WHERE store_id=$1 AND return_id=$2",
    args,
  );
  log("provider_accepted", { ...job, providerRef: provider.provider_ref });
  hooks.afterAccept?.();
  await transaction(workerDb, null, async (db) => {
    const changed = await db.query(
      `UPDATE returns SET refund_state='completed',provider_ref=$3,updated_at=now()
      WHERE store_id=$1 AND id=$2 AND refund_state IN ('pending','failed')`,
      [...args, provider.provider_ref],
    );
    if (changed.rowCount)
      await audit(
        db,
        job.store,
        job.returnId,
        "refund_completed",
        "worker",
        provider.provider_ref,
      );
  });
  log("refund_persisted", job);
}
async function markFailed(job: Job) {
  await transaction(workerDb, null, async (db) => {
    const changed = await db.query(
      `UPDATE returns SET refund_state='failed',updated_at=now()
      WHERE store_id=$1 AND id=$2 AND refund_state='pending'`,
      [job.store, job.returnId],
    );
    if (changed.rowCount)
      await audit(
        db,
        job.store,
        job.returnId,
        "refund_failed",
        "worker",
        "Retry limit reached. Inspect the dead-letter queue.",
      );
  });
}
export async function consume(wait = 10, hooks: Hooks = {}) {
  const { Messages = [] } = await sqs.send(
    new ReceiveMessageCommand({
      QueueUrl: queueUrl,
      WaitTimeSeconds: wait,
      MaxNumberOfMessages: 1,
      MessageSystemAttributeNames: ["ApproximateReceiveCount"],
    }),
    { abortSignal: AbortSignal.timeout((wait + 5) * 1000) },
  );
  for (const message of Messages) {
    let job: Job | undefined;
    const count = Number(message.Attributes?.ApproximateReceiveCount || 1);
    try {
      job = jobSchema.parse(JSON.parse(message.Body || ""));
      await refund(job, hooks);
      await sqs.send(
        new DeleteMessageCommand({
          QueueUrl: queueUrl,
          ReceiptHandle: message.ReceiptHandle,
        }),
        { abortSignal: AbortSignal.timeout(5000) },
      );
    } catch (error) {
      if (job && count >= maxReceives) await markFailed(job);
      log("refund_retry", { ...job, count, message: String(error) });
    }
  }
  return Messages.length;
}
