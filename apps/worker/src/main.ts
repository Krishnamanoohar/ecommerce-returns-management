import { setTimeout as pause } from "node:timers/promises";
import { log } from "../../api/src/db.js";
import { consume, relay, workerDb } from "./refunds.js";
import { sqs } from "./queue.js";

let stopping = false;
process.on("SIGTERM", () => {
  stopping = true;
});
process.on("SIGINT", () => {
  stopping = true;
});
const demo =
  process.env.DEMO_MODE === "true" && Boolean(process.env.SQS_ENDPOINT);
const hooks = {
  failProvider: demo && process.env.DEMO_FAIL_PROVIDER === "true",
  afterAccept:
    demo && process.env.DEMO_CRASH_AFTER_ACCEPT === "true"
      ? () => process.exit(86)
      : undefined,
};
async function loop(
  kind: string,
  work: () => Promise<unknown>,
  interval: number,
) {
  while (!stopping) {
    try {
      if (await work()) continue;
    } catch (error) {
      log("worker_loop_error", { kind, message: String(error) });
    }
    await pause(interval);
  }
}
await Promise.all([
  loop("relay", relay, 500),
  loop("consumer", () => consume(4, hooks), 250),
]);
await workerDb.end();
sqs.destroy();
