import { test, expect } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";

process.loadEnvFile(".env");
test("customer and support see one completed refund after duplicate courier delivery", async ({
  page,
  browser,
}) => {
  const id = "DEMO-" + randomUUID().slice(0, 8);
  const admin = new Pool({ connectionString: process.env.ADMIN_DATABASE_URL });
  await admin.query(
    "INSERT INTO orders VALUES('cedar',$1,'cedar-customer',now(),'USD')",
    [id],
  );
  await admin.query(
    "INSERT INTO order_items VALUES('cedar',$1,'lamp','Oak desk lamp',1,6900,true),('cedar',$1,'towel','Linen hand towel',2,1800,false)",
    [id],
  );
  try {
    await page.goto("/");
    await page.getByLabel("Store ID").fill("cedar");
    await page.getByLabel("Email").fill("customer@cedar.test");
    await page.getByLabel("Password").fill("demo-returns");
    await page.getByRole("button", { name: "Sign in" }).click();
    await page.getByRole("button", { name: "Start a return" }).click();
    await page
      .getByRole("combobox", { name: "Order", exact: true })
      .selectOption(id);
    await page
      .getByRole("combobox", { name: "Item", exact: true })
      .selectOption("lamp");
    await page.getByLabel("Reason").fill("The lamp does not fit on my desk.");
    await page.getByRole("button", { name: "Submit return" }).click();
    await expect(
      page.getByRole("heading", { name: "Oak desk lamp" }),
    ).toBeVisible();
    const url = page.url();
    const agent = await browser.newPage();
    try {
      await agent.goto("/");
      await agent.getByLabel("Store ID").fill("cedar");
      await agent.getByLabel("Email").fill("support@cedar.test");
      await agent.getByLabel("Password").fill("demo-returns");
      await agent.getByRole("button", { name: "Sign in" }).click();
      await expect(
        agent.getByRole("heading", { name: "Support Queue" }),
      ).toBeVisible();
      await agent
        .getByRole("combobox", { name: "Return status", exact: true })
        .selectOption("review");
      await expect(agent).toHaveURL(/state=review/);
      await agent
        .getByRole("row")
        .filter({ hasText: id })
        .getByRole("link")
        .click();
      await expect(agent).toHaveURL(url);
      await agent.getByRole("button", { name: "Approve return" }).click();
      await expect(
        agent.getByText("Approved", { exact: true }).first(),
      ).toBeVisible();
      await agent.getByRole("button", { name: "Send receipt" }).click();
      await expect(agent.getByText("Courier event: waiting.")).toBeVisible();
      await agent.getByRole("button", { name: "Repeat last event" }).click();
      await expect(
        agent.getByText("Duplicate delivery recognized."),
      ).toBeVisible();
      await agent.getByRole("button", { name: "Send pickup" }).click();
      await expect(
        agent.getByText("Refund completed", { exact: true }),
      ).toHaveCount(1);
      await expect(
        page.getByText("Refund completed", { exact: true }),
      ).toHaveCount(1);
      await page
        .getByLabel("Policy question")
        .fill("What is the return window?");
      await page.getByRole("button", { name: "Ask policy" }).click();
      await expect(page.getByText("Policy v2 · window")).toBeVisible();
      const { rows } = await admin.query(
        "SELECT amount FROM provider_refunds WHERE store_id='cedar' AND return_id=$1",
        [url.split("/").at(-1)],
      );
      expect(rows).toEqual([{ amount: "6900" }]);
    } finally {
      await agent.close();
    }
  } finally {
    await admin.end();
  }
});
