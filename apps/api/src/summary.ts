import { createClient } from "redis";
import { pool, transaction } from "./db.js";

const redis = process.env.REDIS_URL
  ? createClient({
      url: process.env.REDIS_URL,
      socket: { connectTimeout: 500, reconnectStrategy: false },
      disableOfflineQueue: true,
    })
  : null;
redis?.on("error", () => {});
void redis?.connect().catch(() => {});

export function closeSummaryCache() {
  if (redis?.isOpen) redis.destroy();
}

export async function summary(store: string) {
  const key = "returns:summary:" + store;
  const saved = await redis?.get(key).catch(() => null);
  if (saved) return JSON.parse(saved);
  const result = await transaction(
    pool,
    store,
    async (db) =>
      (
        await db.query(
          `SELECT
    count(*) FILTER (WHERE state='review')::int AS review,
    count(*) FILTER (WHERE refund_state='pending' AND due_at>=now())::int AS pending,
    count(*) FILTER (WHERE refund_state='pending' AND due_at<now())::int AS delayed,
    count(*) FILTER (WHERE refund_state='failed')::int AS failed,
    count(*) FILTER (WHERE refund_state='completed')::int AS completed FROM returns WHERE store_id=$1`,
          [store],
        )
      ).rows[0],
  );
  await redis?.set(key, JSON.stringify(result), { EX: 5 }).catch(() => {});
  return result;
}
