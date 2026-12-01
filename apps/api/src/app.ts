import express, { type ErrorRequestHandler } from "express";
import { resolve } from "node:path";
import { ZodError } from "zod";
import { HttpError, identity, signIn, signOut } from "./auth.js";
import { courier, demoCourier } from "./courier.js";
import { log } from "./db.js";
import { ask } from "./policy.js";
import {
  decide,
  detail,
  list,
  order,
  orders,
  submit,
  uuid,
} from "./returns.js";
import { summary } from "./summary.js";

export const app = express();
app.disable("x-powered-by");
app.use((_req, res, next) => {
  res.set("X-Content-Type-Options", "nosniff");
  next();
});
app.use("/api", (_req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
});
app.get("/health", (_req, res) => res.json({ status: "ok" }));
app.get("/api/openapi.yaml", (_req, res) =>
  res.sendFile(resolve("apps/api/openapi.yaml")),
);
app.post(
  "/api/courier/:integration",
  express.raw({ type: "application/json", limit: "12kb" }),
  async (req, res) => {
    res.json(await courier(req));
  },
);
app.use(express.json({ limit: "16kb" }));
app.post("/api/session", signIn);
app.delete("/api/session", signOut);
app.get("/api/session", async (req, res) => {
  res.json({
    ...(await identity(req)),
    demo: process.env.DEMO_MODE === "true",
  });
});
app.get("/api/orders", async (req, res) => {
  res.json(await orders(await identity(req, "customer")));
});
app.get("/api/orders/:id", async (req, res) => {
  res.json(await order(await identity(req, "customer"), req.params.id));
});
app.get("/api/returns", async (req, res) => {
  res.json(await list(await identity(req), req.query));
});
app.post("/api/returns", async (req, res) => {
  res.status(201).json(await submit(await identity(req, "customer"), req.body));
});
app.get("/api/returns/:id", async (req, res) => {
  res.json(await detail(await identity(req), uuid.parse(req.params.id)));
});
app.post("/api/returns/:id/decision", async (req, res) => {
  res.json(
    await decide(await identity(req), uuid.parse(req.params.id), req.body),
  );
});
app.post("/api/returns/:id/demo-courier", async (req, res) => {
  const user = await identity(req, "support");
  const id = uuid.parse(req.params.id);
  await detail(user, id);
  res.json(await demoCourier(user, id, req.body));
});
app.get("/api/support/summary", async (req, res) => {
  res.json(await summary((await identity(req, "support")).store));
});
app.post("/api/policy/ask", async (req, res) => {
  res.json(await ask(await identity(req), req.body));
});
app.use("/api", (_req, res) => {
  res.status(404).json({ error: "Endpoint not found." });
});
if (process.env.SERVE_WEB === "true") {
  app.use(express.static(resolve("apps/web/dist")));
  app.get("/{*path}", (_req, res) =>
    res.sendFile(resolve("apps/web/dist/index.html")),
  );
}
const errors: ErrorRequestHandler = (error, _req, res, _next) => {
  if (res.headersSent) {
    _next(error);
    return;
  }
  if (error instanceof HttpError) {
    res.status(error.status).json({ error: error.message, ...error.details });
    return;
  }
  if (error instanceof ZodError) {
    res
      .status(400)
      .json({ error: "Check the values you entered.", issues: error.issues });
    return;
  }
  if (error.status === 400 || error.status === 413) {
    res.status(error.status).json({ error: "Invalid request body." });
    return;
  }
  log("api_error", { message: String(error) });
  res.status(500).json({ error: "Something went wrong. Please retry." });
};
app.use(errors);
