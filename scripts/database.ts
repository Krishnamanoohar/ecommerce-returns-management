import { readFile, readdir } from "node:fs/promises";
import { Pool } from "pg";
import { transaction } from "../apps/api/src/db.js";
import { hashPassword } from "../apps/api/src/password.js";

const admin = new Pool({ connectionString: process.env.ADMIN_DATABASE_URL });
try {
  await transaction(admin, null, async (db) => {
    await db.query("SELECT pg_advisory_xact_lock(721631)");
    for (const [role, url] of [
      ["returns_app", process.env.DATABASE_URL],
      ["returns_worker", process.env.WORKER_DATABASE_URL],
    ]) {
      if (!url) throw new Error("Missing application or worker database URL");
      const password = decodeURIComponent(new URL(url).password);
      const { rows } = await db.query(
        "SELECT format('CREATE ROLE %I LOGIN PASSWORD %L',$1::text,$2::text) AS sql WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=$1)",
        [role, password],
      );
      if (rows.length) await db.query(rows[0].sql);
    }
    await db.query(
      "CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY)",
    );
    for (const name of (await readdir("db/migrations"))
      .filter((name) => name.endsWith(".sql"))
      .sort()) {
      if (
        (
          await db.query("SELECT 1 FROM schema_migrations WHERE name=$1", [
            name,
          ])
        ).rowCount
      )
        continue;
      await db.query(await readFile("db/migrations/" + name, "utf8"));
      await db.query("INSERT INTO schema_migrations VALUES ($1)", [name]);
      console.log("Applied", name);
    }
    if (process.argv.includes("--seed")) {
      if (process.env.DEMO_MODE !== "true")
        throw new Error("Demo mode is required for seeding");
      await db.query(await readFile("db/seed.sql", "utf8"));
      for (const [store, user, role] of [
        ["cedar", "customer", "customer"],
        ["cedar", "support", "support"],
        ["cedar", "neighbor", "customer"],
        ["harbor", "customer", "customer"],
        ["harbor", "support", "support"],
      ]) {
        const id = store + "-" + user;
        await db.query(
          "INSERT INTO users VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING",
          [
            id,
            user + "@" + store + ".test",
            hashPassword("demo-returns"),
            user === "support"
              ? "Support agent"
              : user === "neighbor"
                ? "Alex Morgan"
                : "Jamie Lee",
          ],
        );
        await db.query(
          "INSERT INTO memberships VALUES ($1,$2,$3) ON CONFLICT DO NOTHING",
          [store, id, role],
        );
      }
      for (const [store, id, user] of [
        ["cedar", "CD-1042", "cedar-customer"],
        ["cedar", "CD-1043", "cedar-neighbor"],
        ["harbor", "HB-2051", "harbor-customer"],
      ]) {
        await db.query(
          "INSERT INTO orders VALUES ($1,$2,$3,now()-interval '3 days','USD') ON CONFLICT DO NOTHING",
          [store, id, user],
        );
        await db.query(
          "INSERT INTO order_items VALUES ($1,$2,'lamp','Oak desk lamp',1,6900,true),($1,$2,'towel','Linen hand towel',3,1800,false) ON CONFLICT DO NOTHING",
          [store, id],
        );
      }
      console.log("Seeded demo stores");
    }
  });
} finally {
  await admin.end();
}
