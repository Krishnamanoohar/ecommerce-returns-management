import type { PoolClient } from "pg";
import { z } from "zod";
import { HttpError, type Identity } from "./auth.js";
import { audit, log, pool, transaction } from "./db.js";

export const uuid = z.string().uuid();
const orderId = z.string().min(1).max(80);
const submission = z.object({
  orderId,
  itemId: orderId,
  quantity: z.number().int().positive().max(2147483647),
  reason: z.string().trim().min(3).max(1000),
});
const visible = "(customer_id=$2 OR $3='support')";

export function orders(user: Identity) {
  return transaction(
    pool,
    user.store,
    async (db) =>
      (
        await db.query(
          "SELECT id,purchased_at,currency FROM orders WHERE store_id=$1 AND customer_id=$2 ORDER BY purchased_at DESC,id",
          [user.store, user.id],
        )
      ).rows,
  );
}
export function order(user: Identity, id: string) {
  return transaction(pool, user.store, async (db) => {
    const {
      rows: [order],
    } = await db.query(
      "SELECT * FROM orders WHERE store_id=$1 AND id=$2 AND customer_id=$3",
      [user.store, id, user.id],
    );
    if (!order) throw new HttpError(404, "Order not found.");
    const { rows: items } = await db.query(
      `SELECT i.*,i.quantity-coalesce((
      SELECT sum(r.quantity) FROM returns r WHERE (r.store_id,r.order_id,r.item_id)=(i.store_id,i.order_id,i.id)
      AND r.state NOT IN ('rejected','cancelled')),0) AS remaining FROM order_items i
      WHERE i.store_id=$1 AND i.order_id=$2 ORDER BY i.id`,
      [user.store, id],
    );
    return { ...order, items };
  });
}
export async function submit(user: Identity, body: unknown) {
  const input = submission.parse(body);
  const result = await transaction(pool, user.store, async (db) => {
    const {
      rows: [item],
    } = await db.query(
      `SELECT i.*,o.currency,o.purchased_at FROM order_items i
      JOIN orders o ON (o.store_id,o.id)=(i.store_id,i.order_id)
      WHERE i.store_id=$1 AND i.order_id=$2 AND i.id=$3 AND o.customer_id=$4 FOR UPDATE OF i`,
      [user.store, input.orderId, input.itemId, user.id],
    );
    if (!item) throw new HttpError(404, "Order item not found.");
    const {
      rows: [{ reserved }],
    } = await db.query(
      `SELECT coalesce(sum(quantity),0) AS reserved FROM returns
      WHERE store_id=$1 AND order_id=$2 AND item_id=$3 AND state NOT IN ('rejected','cancelled')`,
      [user.store, input.orderId, input.itemId],
    );
    const remaining = item.quantity - Number(reserved);
    if (input.quantity > remaining)
      throw new HttpError(409, `Only ${remaining} unit(s) remain eligible.`, {
        remaining,
      });
    const {
      rows: [policy],
    } = await db.query(
      `SELECT *,now()>$2::timestamptz + return_days * interval '1 day' AS expired
      FROM policies WHERE store_id=$1 AND effective_from<=current_date AND (effective_to IS NULL OR effective_to>current_date)
      ORDER BY effective_from DESC,version DESC LIMIT 1`,
      [user.store, item.purchased_at],
    );
    if (!policy)
      throw new HttpError(409, "No active return policy is configured.");
    const state = item.manual_review || policy.expired ? "review" : "approved";
    const {
      rows: [record],
    } = await db.query(
      `INSERT INTO returns(store_id,order_id,item_id,customer_id,policy_version,quantity,amount,currency,reason,state)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
      [
        user.store,
        input.orderId,
        input.itemId,
        user.id,
        policy.version,
        input.quantity,
        String(BigInt(item.unit_amount) * BigInt(input.quantity)),
        item.currency,
        input.reason,
        state,
      ],
    );
    await audit(db, user.store, record.id, "return_submitted", user.id);
    await audit(
      db,
      user.store,
      record.id,
      state === "review" ? "review_required" : "approved",
      "policy",
      policy.expired
        ? "Outside the standard return window."
        : item.manual_review
          ? "This item requires manual review."
          : undefined,
    );
    return record;
  });
  log("return_submitted", {
    store: user.store,
    returnId: result.id,
    state: result.state,
  });
  return result;
}
export function detail(user: Identity, id: string) {
  return transaction(pool, user.store, async (db) => {
    const {
      rows: [record],
    } = await db.query(
      `SELECT r.*,i.title FROM returns r JOIN order_items i ON (r.store_id,r.order_id,r.item_id)=(i.store_id,i.order_id,i.id)
      WHERE r.store_id=$1 AND ${visible} AND r.id=$4`,
      [user.store, user.id, user.role, id],
    );
    if (!record) throw new HttpError(404, "Return not found.");
    const { rows: timeline } = await db.query(
      "SELECT id,event,actor,detail,created_at FROM audit WHERE store_id=$1 AND return_id=$2 ORDER BY id",
      [user.store, id],
    );
    return { ...record, timeline };
  });
}
const filters = z.object({
  state: z
    .enum([
      "review",
      "approved",
      "picked_up",
      "received",
      "rejected",
      "cancelled",
    ])
    .optional(),
  refund: z
    .enum(["none", "pending", "delayed", "failed", "completed"])
    .optional(),
  cursor: z.string().max(250).optional(),
});
const cursorSchema = z.tuple([z.string().datetime({ offset: true }), uuid]);
export function list(user: Identity, query: unknown) {
  const { state, refund, cursor } = filters.parse(query);
  let before: [string, string] | undefined;
  if (cursor) {
    try {
      before = cursorSchema.parse(
        JSON.parse(Buffer.from(cursor, "base64url").toString()),
      );
    } catch {
      throw new HttpError(400, "Invalid pagination cursor.");
    }
  }
  return transaction(pool, user.store, async (db) => {
    const { rows } = await db.query(
      `SELECT r.*,i.title,to_char(r.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_time
      FROM returns r JOIN order_items i ON (r.store_id,r.order_id,r.item_id)=(i.store_id,i.order_id,i.id)
      WHERE r.store_id=$1 AND ${visible}
      AND ($4::text IS NULL OR r.state=$4)
      AND ($5::text IS NULL OR ($5='delayed' AND refund_state='pending' AND due_at<now())
        OR ($5='pending' AND refund_state='pending' AND due_at>=now()) OR ($5 NOT IN ('pending','delayed') AND refund_state=$5))
      AND ($6::timestamptz IS NULL OR (r.created_at,r.id)<($6,$7::uuid)) ORDER BY r.created_at DESC,r.id DESC LIMIT 16`,
      [user.store, user.id, user.role, state, refund, before?.[0], before?.[1]],
    );
    const items = rows.slice(0, 15);
    const last = items.at(-1);
    return {
      items,
      nextCursor:
        rows.length > 15 && last
          ? Buffer.from(JSON.stringify([last.cursor_time, last.id])).toString(
              "base64url",
            )
          : null,
    };
  });
}
export function decide(user: Identity, id: string, body: unknown) {
  const { action, note } = z
    .object({
      action: z.enum(["approve", "reject", "cancel"]),
      note: z.string().trim().max(1000).optional(),
    })
    .parse(body);
  return transaction(pool, user.store, async (db) => {
    const {
      rows: [record],
    } = await db.query(
      `SELECT * FROM returns WHERE store_id=$1 AND ${visible} AND id=$4 FOR UPDATE`,
      [user.store, user.id, user.role, id],
    );
    if (!record) throw new HttpError(404, "Return not found.");
    if (action !== "cancel" && user.role !== "support")
      throw new HttpError(403, "Support approval is required.");
    if (
      action === "cancel"
        ? !["review", "approved"].includes(record.state)
        : record.state !== "review"
    ) {
      throw new HttpError(
        409,
        "This return has already changed. Review the latest timeline.",
        { state: record.state },
      );
    }
    const state = {
      approve: "approved",
      reject: "rejected",
      cancel: "cancelled",
    }[action];
    if (action === "approve")
      return {
        state: await reconcileCourier(db, user.store, id, state, user.id, note),
      };
    await db.query(
      "UPDATE returns SET state=$3,updated_at=now() WHERE store_id=$1 AND id=$2",
      [user.store, id, state],
    );
    await audit(db, user.store, id, state, user.id, note);
    await db.query(
      "UPDATE courier_events SET outcome='manual_attention' WHERE store_id=$1 AND return_id=$2 AND outcome='waiting'",
      [user.store, id],
    );
    return { state };
  });
}
export async function reconcileCourier(
  db: PoolClient,
  store: string,
  id: string,
  state: string,
  approvingActor?: string,
  note?: string,
) {
  if (approvingActor) {
    await db.query(
      "UPDATE returns SET state='approved',updated_at=now() WHERE store_id=$1 AND id=$2",
      [store, id],
    );
    await audit(db, store, id, "approved", approvingActor, note);
  }
  const transitions = [
    ["pickup", "approved", "picked_up"],
    ["receipt", "picked_up", "received"],
  ] as const;
  for (const [kind, required, next] of transitions) {
    if (state !== required) continue;
    const {
      rows: [event],
    } = await db.query(
      `SELECT integration_id,event_id FROM courier_events
      WHERE store_id=$1 AND return_id=$2 AND kind=$3 AND outcome='waiting' ORDER BY created_at,event_id LIMIT 1`,
      [store, id, kind],
    );
    if (!event) continue;
    await db.query(
      `UPDATE returns SET state=$3,updated_at=now(),
      refund_state=CASE WHEN $3='received' THEN 'pending' ELSE refund_state END,
      due_at=CASE WHEN $3='received' THEN now()+interval '7 days' ELSE due_at END WHERE store_id=$1 AND id=$2`,
      [store, id, next],
    );
    await audit(db, store, id, next, event.integration_id, event.event_id);
    await db.query(
      "UPDATE courier_events SET outcome=CASE WHEN (integration_id,event_id)=($4,$5) THEN 'applied' ELSE 'late' END WHERE store_id=$1 AND return_id=$2 AND kind=$3 AND outcome='waiting'",
      [store, id, kind, event.integration_id, event.event_id],
    );
    if (next === "received") {
      await audit(db, store, id, "refund_pending", "system");
      await db.query("INSERT INTO outbox(store_id,return_id) VALUES ($1,$2)", [
        store,
        id,
      ]);
    }
    state = next;
  }
  return state;
}
