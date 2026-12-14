import { test, expect } from "@playwright/test";
import { login } from "./helpers";

test("switches the dashboard year with the arrow buttons", async ({ page }) => {
  await login(page);
  await page.goto("/dashboard?year=2026");
  await expect(page.getByRole("heading", { name: "Dashboard 2026" })).toBeVisible();

  await page.getByRole("link", { name: "Nächstes Jahr" }).click();
  await page.waitForURL("**/dashboard?year=2027");
  await expect(page.getByRole("heading", { name: "Dashboard 2027" })).toBeVisible();

  await page.getByRole("link", { name: "Vorheriges Jahr" }).click();
  await expect(page.getByRole("heading", { name: "Dashboard 2026" })).toBeVisible();
  await page.getByRole("link", { name: "Vorheriges Jahr" }).click();
  await page.waitForURL("**/dashboard?year=2025");
  await expect(page.getByRole("heading", { name: "Dashboard 2025" })).toBeVisible();
});

test("falls back to the current year for an invalid year parameter", async ({ page }) => {
  await login(page);
  await page.goto("/dashboard?year=abc");
  await expect(page.getByRole("heading", { name: /^Dashboard \d{4}$/ })).toBeVisible();
});
