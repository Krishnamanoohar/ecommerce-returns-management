import { readFile } from "node:fs/promises";

if (!process.env.OPENAI_API_KEY)
  throw new Error("Set OPENAI_API_KEY in both the runner and API environment.");
const base = process.env.LIVE_POLICY_URL || "http://127.0.0.1:3001";
const signIn = await fetch(base + "/api/session", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    email: "customer@cedar.test",
    password: "demo-returns",
    store: "cedar",
  }),
});
if (!signIn.ok) throw new Error("Live test sign-in failed");
const cookie = signIn.headers.get("set-cookie")?.split(";")[0] || "";
const fixtures = JSON.parse(
  await readFile("tests/policy-fixtures.json", "utf8"),
);
for (const fixture of fixtures) {
  const response = await fetch(base + "/api/policy/ask", {
    method: "POST",
    headers: { "Content-Type": "application/json", cookie },
    body: JSON.stringify({ question: fixture.question }),
  });
  const result = await response.json();
  if (
    !response.ok ||
    result.notice ||
    (fixture.section
      ? !result.citations?.some(
          (p: { section: string; version: number }) =>
            p.section === fixture.section && p.version === fixture.version,
        )
      : result.citations?.length !== 0)
  )
    throw new Error("Live fixture failed: " + fixture.question);
  console.log("Passed:", fixture.question);
}
