import { Pool, type PoolClient } from "pg";

export const pool = new Pool({ connectionString: process.env.DATABASE_URL });

export async function transaction<T>(
  pool: Pool,
  store: string | null,
  fn: (db: PoolClient) => Promise<T>,
) {
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    if (store)
      await db.query("SELECT set_config('returns.store',$1,true)", [store]);
    const result = await fn(db);
    await db.query("COMMIT");
    return result;
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  } finally {
    db.release();
  }
}

export async function audit(
  db: PoolClient,
  store: string,
  id: string,
  event: string,
  actor: string,
  detail?: string,
) {
  await db.query(
    "INSERT INTO audit(store_id,return_id,event,actor,detail) VALUES ($1,$2,$3,$4,$5)",
    [store, id, event, actor, detail],
  );
}

export function log(event: string, fields: Record<string, unknown> = {}) {
  console.log(
    JSON.stringify({ time: new Date().toISOString(), event, ...fields }),
  );
}
