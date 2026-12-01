import { app } from "./app.js";
import { log } from "./db.js";

const port = Number(process.env.PORT || 3001);
const host = process.env.DEMO_MODE === "true" ? "127.0.0.1" : "0.0.0.0";
app.listen(port, host, () => log("api_listening", { port, host }));
