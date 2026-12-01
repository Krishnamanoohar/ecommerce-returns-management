import { afterAll, beforeAll, expect, jest, test } from "@jest/globals";
import type { Server } from "node:http";
import { readFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { setTimeout as pause } from "node:timers/promises";
import { GetQueueAttributesCommand } from "@aws-sdk/client-sqs";
import { Pool } from "pg";
import { app } from "../apps/api/src/app.js";
import { pool, transaction } from "../apps/api/src/db.js";
import { consume, relay, workerDb } from "../apps/worker/src/refunds.js";
import { closeSummaryCache } from "../apps/api/src/summary.js";
import { sqs } from "../apps/worker/src/queue.js";

jest.setTimeout(40_000);
const admin = new Pool({ connectionString: process.env.ADMIN_DATABASE_URL });
let server: Server;
let base: string;
const orderId = "TEST-" + randomUUID().slice(0, 8);
let customer: string,
  support: string,
  neighbor: string,
  harbor: string,
  returnId: string;

async function request(
  path: string,
  cookie = "",
  method = "GET",
  body?: unknown,
) {
  const response = await fetch(base + "/api" + path, {
    method,
    headers: { cookie, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return {
    status: response.status,
    body: await response.json(),
    cookie: response.headers.get("set-cookie")?.split(";")[0] || "",
  };
}
async function login(email: string, store = "cedar") {
  const result = await request("/session", "", "POST", {
    email,
    store,
    password: "demo-returns",
  });
  expect(result.status).toBe(200);
  return result.cookie;
}
const submit = (itemId: string, quantity = 1) =>
  request("/returns", customer, "POST", {
    orderId,
    itemId,
    quantity,
    reason: "Changed my mind",
  });
const decide = (id: string, action: string) =>
  request("/returns/" + id + "/decision", support, "POST", { action });
const courier = (id: string, kind: string, eventId = randomUUID().toString()) =>
  request("/returns/" + id + "/demo-courier", support, "POST", {
    kind,
    eventId,
  });
const getDetail = (id: string) => request("/returns/" + id, support);
async function queueCount(url: string) {
  const { Attributes } = await sqs.send(
    new GetQueueAttributesCommand({
      QueueUrl: url,
      AttributeNames: ["ApproximateNumberOfMessages"],
    }),
  );
  return Number(Attributes?.ApproximateNumberOfMessages || 0);
}
beforeAll(async () => {
  delete process.env.OPENAI_API_KEY;
  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Cannot bind test API");
  process.env.PORT = String(address.port);
  base = "http://127.0.0.1:" + address.port;
  await admin.query(
    "INSERT INTO orders VALUES('cedar',$1,'cedar-customer',now(),'USD')",
    [orderId],
  );
  await admin.query(
    "INSERT INTO order_items VALUES('cedar',$1,'lamp','Test lamp',1,6900,true),('cedar',$1,'towel','Test towel',3,1800,false)",
    [orderId],
  );
  [customer, support, neighbor, harbor] = await Promise.all([
    login("customer@cedar.test"),
    login("support@cedar.test"),
    login("neighbor@cedar.test"),
    login("support@harbor.test", "harbor"),
  ]);
});
afterAll(async () => {
  server?.close();
  if (process.env.ADMIN_DATABASE_URL)
    await transaction(admin, null, async (db) => {
      for (const table of [
        "provider_refunds",
        "outbox",
        "audit",
        "courier_events",
      ]) {
        await db.query(
          `DELETE FROM ${table} WHERE store_id='cedar' AND return_id IN (SELECT id FROM returns WHERE store_id='cedar' AND order_id=$1)`,
          [orderId],
        );
      }
      for (const table of ["returns", "order_items"])
        await db.query(
          `DELETE FROM ${table} WHERE store_id='cedar' AND order_id=$1`,
          [orderId],
        );
      await db.query("DELETE FROM orders WHERE store_id='cedar' AND id=$1", [
        orderId,
      ]);
    });
  await Promise.all([pool.end(), admin.end(), workerDb.end()]);
  sqs.destroy();
  closeSummaryCache();
});
test("last unit is reserved once and returns are scoped to customer and store", async () => {
  const results = await Promise.all([submit("lamp"), submit("lamp")]);
  expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
  const accepted = results.find((r) => r.status === 201)!.body;
  expect(accepted.amount).toBe("6900");
  expect(results.find((r) => r.status === 409)?.body.remaining).toBe(0);
  returnId = accepted.id;
  expect((await request("/orders/" + orderId, neighbor)).status).toBe(404);
  expect((await request("/orders/HB-2051", customer)).status).toBe(404);
  expect((await request("/returns/" + returnId, neighbor)).status).toBe(404);
  expect((await request("/returns/" + returnId, harbor)).status).toBe(404);
  expect((await request("/returns", neighbor)).body.items).toEqual([]);
  expect((await request("/support/summary", customer)).status).toBe(403);
  expect((await request("/support/summary", harbor)).body.review).toBe(0);
});
test("actual non-owner role enforces RLS even without an explicit store predicate", async () => {
  const {
    rows: [role],
  } = await pool.query(
    "SELECT current_user AS name,rolbypassrls FROM pg_roles WHERE rolname=current_user",
  );
  expect(role).toEqual({ name: "returns_app", rolbypassrls: false });
  expect((await pool.query("SELECT id FROM orders")).rows).toEqual([]);
  await transaction(pool, "cedar", async (db) => {
    expect(
      (await db.query("SELECT id FROM orders WHERE store_id='harbor'")).rows,
    ).toEqual([]);
    expect(
      (await db.query("SELECT body FROM passages WHERE store_id='harbor'"))
        .rows,
    ).toEqual([]);
  });
});
test("courier deduplication and a real crash after acceptance keep one successful refund", async () => {
  const id = returnId;
  expect((await decide(id, "approve")).status).toBe(200);
  expect((await decide(id, "reject")).status).toBe(409);
  const event = randomUUID();
  expect((await courier(id, "receipt", event)).body.outcome).toBe("waiting");
  expect((await courier(id, "receipt", event)).body.duplicate).toBe(true);
  expect((await courier(id, "pickup")).body.outcome).toBe("applied");
  expect((await courier(id, "pickup")).body.outcome).toBe("late");
  expect((await courier(id, "receipt", event)).body.outcome).toBe("applied");
  expect(
    (
      await request("/courier/cedar-courier", "", "POST", {
        eventId: event,
        returnId: id,
        kind: "receipt",
      })
    ).status,
  ).toBe(401);
  expect(await relay()).toBe(true);
  const child = spawn(
    process.execPath,
    ["--env-file=.env", "--import", "tsx", "apps/worker/src/main.ts"],
    {
      env: { ...process.env, DEMO_CRASH_AFTER_ACCEPT: "true" },
      stdio: "ignore",
    },
  );
  try {
    expect((await once(child, "exit"))[0]).toBe(86);
  } finally {
    child.kill();
  }
  const provider = async () =>
    (
      await admin.query(
        "SELECT provider_ref,amount FROM provider_refunds WHERE store_id=$1 AND return_id=$2",
        ["cedar", id],
      )
    ).rows;
  const first = await provider();
  expect(first).toHaveLength(1);
  expect(first[0].amount).toBe("6900");
  expect((await getDetail(id)).body.refund_state).toBe("pending");
  expect(await consume(8)).toBe(1);
  const record = (await getDetail(id)).body;
  expect(record.refund_state).toBe("completed");
  expect(record.provider_ref).toBe(first[0].provider_ref);
  expect(await provider()).toEqual(first);
  const events = record.timeline.map((item: { event: string }) => item.event);
  for (const event of ["picked_up", "received", "refund_completed"])
    expect(events.filter((name: string) => name === event)).toHaveLength(1);
});
test("cancellation releases quantity and repeated provider failures can be replayed", async () => {
  const cancelled = await submit("towel", 3);
  expect(cancelled.status).toBe(201);
  expect((await submit("towel")).status).toBe(409);
  expect((await decide(cancelled.body.id, "cancel")).status).toBe(200);
  const {
    body: { id },
  } = await submit("towel", 2);
  expect((await courier(id, "pickup")).status).toBe(200);
  expect((await courier(id, "receipt")).status).toBe(200);
  expect(await relay()).toBe(true);
  for (let i = 0; i < 3; i++)
    expect(await consume(8, { failProvider: true })).toBe(1);
  expect((await getDetail(id)).body.refund_state).toBe("failed");
  for (let i = 0; i < 8 && !(await queueCount(process.env.DLQ_URL!)); i++) {
    await pause(1000);
    await consume(0);
  }
  expect(await queueCount(process.env.DLQ_URL!)).toBe(1);
  const replay = spawn(
    process.execPath,
    ["--env-file=.env", "--import", "tsx", "scripts/queue.ts", "--replay"],
    { stdio: "ignore" },
  );
  expect((await once(replay, "exit"))[0]).toBe(0);
  expect(await consume(4)).toBe(1);
  const record = (await getDetail(id)).body;
  expect(record.refund_state).toBe("completed");
  expect(record.amount).toBe("3600");
});
test("policy evaluation is scoped to applicable version and authorized case", async () => {
  const fixtures = JSON.parse(
    readFileSync("tests/policy-fixtures.json", "utf8"),
  );
  for (const fixture of fixtures) {
    const { body } = await request("/policy/ask", customer, "POST", {
      question: fixture.question,
    });
    if (fixture.section) {
      expect(body.citations).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            section: fixture.section,
            version: fixture.version,
          }),
        ]),
      );
      expect(body.answer).toContain(fixture.includes);
    } else expect(body.citations).toEqual([]);
    expect(body.notice).toContain("Live AI is unavailable");
  }
  expect(
    (
      await request("/policy/ask", neighbor, "POST", {
        question: "refund",
        returnId,
      })
    ).status,
  ).toBe(404);
  expect(
    (
      await request("/policy/ask", harbor, "POST", {
        question: "refund",
        returnId,
      })
    ).status,
  ).toBe(404);
});
test("support cursor preserves every case when timestamps coincide", async () => {
  await transaction(admin, null, async (db) => {
    await db.query(
      `INSERT INTO order_items(store_id,order_id,id,title,quantity,unit_amount)
      SELECT 'cedar',$1,'page-'||n,'Pagination item',1,100 FROM generate_series(1,17) n`,
      [orderId],
    );
    await db.query(
      `INSERT INTO returns(store_id,order_id,item_id,customer_id,policy_version,quantity,amount,currency,reason,state)
      SELECT 'cedar',$1,'page-'||n,'cedar-customer',2,1,100,'USD','Pagination fixture','rejected'
      FROM generate_series(1,17) n`,
      [orderId],
    );
  });
  const first = await request("/returns?state=rejected", support);
  expect(first.status).toBe(200);
  expect(first.body.items).toHaveLength(15);
  expect(first.body.nextCursor).toBeTruthy();
  const second = await request(
    "/returns?state=rejected&cursor=" + first.body.nextCursor,
    support,
  );
  expect(second.status).toBe(200);
  const own = [...first.body.items, ...second.body.items].filter(
    (row) => row.order_id === orderId,
  );
  expect(own).toHaveLength(17);
  expect(new Set(own.map((row) => row.id)).size).toBe(17);
});
