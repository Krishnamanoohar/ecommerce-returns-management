import { createHash, randomBytes } from "node:crypto";
import type { Request, Response } from "express";
import { z } from "zod";
import { pool } from "./db.js";
import { verifyPassword } from "./password.js";

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
    public details?: Record<string, unknown>,
  ) {
    super(message);
  }
}

export type Identity = {
  id: string;
  name: string;
  store: string;
  role: "customer" | "support";
  store_name: string;
};
const digest = (value: string) =>
  createHash("sha256").update(value).digest("hex");
const cookie = (req: Request) =>
  req.headers.cookie?.match(
    /(?:^|;\s*)returns_session=([a-f0-9]{64})(?:;|$)/,
  )?.[1];
const options = {
  httpOnly: true,
  sameSite: "strict" as const,
  secure: process.env.NODE_ENV === "production",
  path: "/",
};

export async function signIn(req: Request, res: Response) {
  const { email, password, store } = z
    .object({
      email: z.string().email(),
      password: z.string().min(1).max(128),
      store: z.string().min(1),
    })
    .parse(req.body);
  const {
    rows: [user],
  } = await pool.query(
    "SELECT u.*,m.role,m.store_id AS store,s.name AS store_name FROM users u JOIN memberships m ON m.user_id=u.id JOIN stores s ON s.id=m.store_id WHERE u.email=$1 AND m.store_id=$2",
    [email.trim().toLowerCase(), store],
  );
  if (!user || !verifyPassword(password, user.password))
    throw new HttpError(401, "Invalid sign-in details.");
  const token = randomBytes(32).toString("hex");
  await pool.query(
    "INSERT INTO sessions VALUES ($1,$2,$3,now()+interval '8 hours')",
    [digest(token), store, user.id],
  );
  res
    .cookie("returns_session", token, { ...options, maxAge: 28_800_000 })
    .json({
      id: user.id,
      name: user.name,
      store,
      role: user.role,
      store_name: user.store_name,
    });
}

export async function identity(
  req: Request,
  role?: Identity["role"],
): Promise<Identity> {
  const token = cookie(req);
  if (!token) throw new HttpError(401, "Sign in to continue.");
  const {
    rows: [user],
  } = await pool.query<Identity>(
    "SELECT u.id,u.name,m.role,m.store_id AS store,s.name AS store_name FROM sessions x JOIN memberships m USING(store_id,user_id) JOIN users u ON u.id=m.user_id JOIN stores s ON s.id=m.store_id WHERE x.token=$1 AND x.expires>now()",
    [digest(token)],
  );
  if (!user) throw new HttpError(401, "Your session has expired.");
  if (role && user.role !== role)
    throw new HttpError(403, "This action requires a " + role + " account.");
  return user;
}

export async function signOut(req: Request, res: Response) {
  const token = cookie(req);
  if (token)
    await pool.query("DELETE FROM sessions WHERE token=$1", [digest(token)]);
  res.clearCookie("returns_session", options).sendStatus(204);
}
