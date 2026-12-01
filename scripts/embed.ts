import { Pool } from "pg";
import { embed } from "../apps/api/src/policy.js";

if (!process.env.OPENAI_API_KEY)
  throw new Error("OPENAI_API_KEY is required for live ingestion.");
const db = new Pool({ connectionString: process.env.WORKER_DATABASE_URL });
try {
  const { rows } = await db.query(
    "SELECT store_id,version,section,body FROM passages WHERE embedding IS NULL ORDER BY store_id,version,section",
  );
  for (const row of rows) {
    const vector = await embed(row.body);
    await db.query(
      "UPDATE passages SET embedding=$4 WHERE store_id=$1 AND version=$2 AND section=$3 AND body=$5",
      [row.store_id, row.version, row.section, vector, row.body],
    );
    console.log("Embedded", row.store_id, row.version, row.section);
  }
} finally {
  await db.end();
}
