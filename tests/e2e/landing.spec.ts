import { expect, test } from "@playwright/test";

test("landing renders the brand, headline and entry button without horizontal overflow", async ({ page }, info) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));

  await page.goto("/");
  // toBeVisible() accepts opacity 0, so wait for the entrance sequence to finish fading the hero in.
  const hero = page.locator(".landing-hero");
  await expect(hero).toHaveClass(/hero-visible/, { timeout: 6000 });
  await expect.poll(() => hero.evaluate((el) => Number(getComputedStyle(el).opacity)), { timeout: 3000 }).toBe(1);
  await expect(page.getByRole("heading", { level: 1, name: "Stay Ahead of Overdue Service" })).toBeInViewport();
  await expect(page.getByRole("img", { name: "Torqueline" })).toBeVisible();
  await expect(page.getByRole("button", { name: /Get started|Open my fleet/ })).toBeEnabled();
  expect(pageErrors).toEqual([]);

  const overflow = await page.evaluate(() => {
    const hero = document.querySelector(".landing-hero-center")!.getBoundingClientRect();
    return { hero: [Math.round(hero.left), Math.round(hero.right)], viewport: window.innerWidth };
  });
  expect(overflow.hero[0]).toBeGreaterThanOrEqual(0);
  expect(overflow.hero[1]).toBeLessThanOrEqual(overflow.viewport);

  await page.screenshot({ path: `test-results/landing-${info.project.name}.png` });
});

test("reduced motion shows the hero immediately and boot scripts restore saved preferences", async ({ browser }) => {
  const context = await browser.newContext({ reducedMotion: "reduce" });
  const page = await context.newPage();
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.addInitScript(() => {
    localStorage.setItem("torqueline_theme", "light");
    localStorage.setItem("torqueline_gear_style", "amber");
  });
  await page.goto("/");
  await expect(page.locator(".landing-hero")).toHaveClass(/hero-visible/, { timeout: 1000 });
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await expect(page.locator("html")).toHaveAttribute("data-gear-style", "amber");
  expect(pageErrors).toEqual([]);
  await context.close();
});

test("health endpoint, security headers, auth proxy guards, and branded 404 hold on the live server", async ({ request, page }) => {
  const health = await request.get("/api/health");
  expect(health.status()).toBe(200);
  expect(health.headers()["cache-control"]).toContain("no-store");
  expect(await health.json()).toMatchObject({ status: "ok" });

  const home = await request.get("/");
  expect(home.headers()["x-content-type-options"]).toBe("nosniff");
  expect(home.headers()["x-frame-options"]).toBe("DENY");
  expect(home.headers()["content-security-policy"]).toContain("frame-ancestors 'none'");
  expect(home.headers()["referrer-policy"]).toBe("strict-origin-when-cross-origin");

  const resetPage = await request.get("/auth/reset-password");
  expect(resetPage.headers()["referrer-policy"]).toBe("no-referrer");

  const blockedReset = await request.post("/api/auth/reset-password", { data: { token: "t", newPassword: "x" } });
  expect(blockedReset.status()).toBe(404);

  const traversal = await request.get("/api/auth/%2e%2e/admin");
  expect([400, 404]).toContain(traversal.status());

  const missing = await page.goto("/this-route-does-not-exist");
  expect(missing?.status()).toBe(404);
  await expect(page.getByRole("heading", { level: 1, name: /Page not found/i })).toBeVisible();
});
