import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import type { Request } from "express";
import { z } from "zod";
import { HttpError, type Identity } from "./auth.js";
import { log, pool, transaction } from "./db.js";
import { reconcileCourier, uuid } from "./returns.js";

const update = z
  .object({
    eventId: z.string().min(1).max(128),
    returnId: uuid,
    kind: z.enum(["pickup", "receipt"]),
  })
  .strict();

function integrationSecret(integration: string) {
  if (process.env.COURIER_SECRETS) {
    const secrets = z
      .record(z.string(), z.string().min(16))
      .parse(JSON.parse(process.env.COURIER_SECRETS));
    return Object.hasOwn(secrets, integration)
      ? secrets[integration]
      : undefined;
  }
  return process.env.DEMO_MODE === "true"
    ? process.env.COURIER_SECRET
    : undefined;
}
function signature(integration: string, body: Buffer, secret: string) {
  return createHmac("sha256", secret)
    .update(integration + "\n")
    .update(body)
    .digest("hex");
}
export async function courier(req: Request) {
  const integration = z.string().min(1).max(100).parse(req.params.integration);
  const signed = req.get("x-courier-signature") || "";
  const secret = integrationSecret(integration);
  if (
    !secret ||
    !Buffer.isBuffer(req.body) ||
    !/^[a-f0-9]{64}$/.test(signed) ||
    !timingSafeEqual(
      Buffer.from(signed),
      Buffer.from(signature(integration, req.body, secret)),
    )
  ) {
    throw new HttpError(401, "Invalid courier signature.");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(req.body.toString("utf8"));
  } catch {
    throw new HttpError(400, "Invalid courier JSON.");
  }
  const payload = update.parse(parsed);
  const {
    rows: [trusted],
  } = await pool.query("SELECT store_id FROM integrations WHERE id=$1", [
    integration,
  ]);
  if (!trusted) throw new HttpError(404, "Unknown courier integration.");
  const store = trusted.store_id as string;
  const result = await transaction(pool, store, async (db) => {
    const {
      rows: [record],
    } = await db.query(
      "SELECT state FROM returns WHERE store_id=$1 AND id=$2 FOR UPDATE",
      [store, payload.returnId],
    );
    const state = record?.state;
    const outcome =
      !state || ["rejected", "cancelled"].includes(state)
        ? "manual_attention"
        : state === "received" ||
            (state === "picked_up" && payload.kind === "pickup")
          ? "late"
          : "waiting";
    const key = [store, integration, payload.eventId];
    const inserted = await db.query(
      `INSERT INTO courier_events(store_id,integration_id,event_id,return_id,kind,outcome)
      VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`,
      [...key, payload.returnId, payload.kind, outcome],
    );
    if (!inserted.rowCount) {
      const {
        rows: [existing],
      } = await db.query(
        "SELECT return_id,kind,outcome FROM courier_events WHERE store_id=$1 AND integration_id=$2 AND event_id=$3",
        key,
      );
      if (
        existing.return_id !== payload.returnId ||
        existing.kind !== payload.kind
      )
        throw new HttpError(409, "Courier event ID is already in use.");
      return { duplicate: true, outcome: existing.outcome };
    }
    if (outcome === "waiting")
      await reconcileCourier(db, store, payload.returnId, state);
    const {
      rows: [saved],
    } = await db.query(
      "SELECT outcome FROM courier_events WHERE store_id=$1 AND integration_id=$2 AND event_id=$3",
      key,
    );
    return { duplicate: false, outcome: saved.outcome };
  });
  log("courier_event", {
    store,
    returnId: payload.returnId,
    eventId: payload.eventId,
    ...result,
  });
  return result;
}
export async function demoCourier(
  user: Identity,
  returnId: string,
  body: unknown,
) {
  if (process.env.DEMO_MODE !== "true" || !process.env.COURIER_SECRET)
    throw new HttpError(404, "Demo courier is unavailable.");
  const payload = update.parse({
    eventId: randomUUID(),
    ...z
      .object({
        kind: z.enum(["pickup", "receipt"]),
        eventId: z.string().optional(),
      })
      .parse(body),
    returnId,
  });
  const raw = Buffer.from(JSON.stringify(payload));
  const integration = user.store + "-courier";
  const response = await fetch(
    `http://127.0.0.1:${process.env.PORT || 3001}/api/courier/${integration}`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-courier-signature": signature(
          integration,
          raw,
          process.env.COURIER_SECRET,
        ),
      },
      body: raw,
    },
  );
  const result = await response.json();
  if (!response.ok) throw new HttpError(response.status, result.error);
  return { ...result, eventId: payload.eventId };
}
