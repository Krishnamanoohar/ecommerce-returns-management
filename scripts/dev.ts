import { spawn } from "node:child_process";

const processes = [
  spawn(process.execPath, ["--import", "tsx", "apps/api/src/server.ts"], {
    stdio: "inherit",
  }),
  ...(process.env.SKIP_WORKER === "true"
    ? []
    : [
        spawn(
          process.execPath,
          ["--import", "tsx", "apps/worker/src/main.ts"],
          { stdio: "inherit" },
        ),
      ]),
  spawn(
    process.execPath,
    ["node_modules/vite/bin/vite.js", "apps/web", "--strictPort"],
    { stdio: "inherit" },
  ),
];
let stopping = false;
function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  process.exitCode = code;
  for (const child of processes) child.kill("SIGTERM");
}
process.once("SIGINT", () => stop());
process.once("SIGTERM", () => stop());
for (const child of processes) child.on("exit", (code) => stop(code ?? 1));
