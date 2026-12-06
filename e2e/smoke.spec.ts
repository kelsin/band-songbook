// End-to-end smoke test against the real Docker image (see e2e/run.sh): sign in through the
// OIDC stub, claim admin with the setup token, create a song with a guitar block, see the
// staff and then the tab, sync, go offline, reload, and still read the song.
import { expect, test } from "@playwright/test";

const SETUP_TOKEN = process.env.SONGBOOK_SETUP_TOKEN ?? "";
const TITLE = "E2E Smoke Song";
const SONG = [
  "---",
  `title: ${TITLE}`,
  "tuning: Standard",
  "---",
  "",
  "## Riff",
  "```ly guitar",
  "\\relative c' { d4 e f g }",
  "```",
  "",
].join("\n");

test("claim admin, create a song, read it offline", async ({ page, context }) => {
  expect(SETUP_TOKEN.length).toBeGreaterThanOrEqual(32);

  const cspViolations: string[] = [];
  page.on("console", (msg) => {
    if (/Content Security Policy/i.test(msg.text())) cspViolations.push(msg.text());
  });

  // The shell is served with the CSP and hardening headers.
  const shell = await context.request.get("/");
  expect(shell.status()).toBe(200);
  expect(shell.headers()["content-security-policy"]).toContain("script-src 'self'");
  expect(shell.headers()["x-content-type-options"]).toBe("nosniff");

  // Sign in through the OIDC stub (it approves at once) and claim admin. The web app has no
  // setup screen yet, so the claim is posted from the browser context, sharing its cookies.
  const login = await context.request.get("/auth/login");
  expect(login.status()).toBe(200);
  const claim = await context.request.post("/api/setup", { data: { token: SETUP_TOKEN } });
  expect(claim.status()).toBe(200);
  expect((await claim.json()).user.isAdmin).toBe(true);

  // Create the song in the editor.
  await page.goto("/songs/new");
  await expect(page.getByRole("link", { name: "Admin" })).toBeVisible();
  await page.getByLabel("Song source").fill(SONG);
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.getByRole("link", { name: "View song" })).toBeVisible();

  // Open the reader once the server's LilyPond render has arrived in the editor preview.
  const preview = page.getByLabel("Preview");
  await expect(preview.getByRole("button", { name: "Tab" })).toBeVisible({ timeout: 60_000 });
  await page.getByRole("button", { name: "Sync now" }).click();
  await expect(page.getByRole("button", { name: "Sync now" })).toBeEnabled();
  await page.getByRole("link", { name: "View song" }).click();

  await expect(page.getByRole("heading", { name: TITLE })).toBeVisible();
  const notation = page.locator(".svg svg");
  const staffButton = page.getByRole("button", { name: "Staff" });
  const tabButton = page.getByRole("button", { name: "Tab" });
  await expect(staffButton).toHaveAttribute("aria-pressed", "true");
  await expect(notation).toBeVisible();
  const staff = await notation.innerHTML();
  await tabButton.click();
  await expect(tabButton).toHaveAttribute("aria-pressed", "true");
  await expect(notation).toBeVisible();
  expect(await notation.innerHTML()).not.toBe(staff);

  // Sync, and make sure the service worker controls the page before going offline.
  await page.getByRole("button", { name: "Sync now" }).click();
  await expect(page.getByRole("button", { name: "Sync now" })).toBeEnabled();
  await expect(page.getByRole("navigation")).toContainText(/1 song\s*· synced/);
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await expect.poll(() => page.evaluate(() => navigator.serviceWorker.controller !== null)).toBe(true);

  await context.setOffline(true);
  await page.reload();
  await expect(page.getByRole("heading", { name: TITLE })).toBeVisible();
  await expect(page.getByText("Offline: showing the cached library.")).toBeVisible();
  await expect(notation).toBeVisible();
  await tabButton.click();
  await expect(notation).toBeVisible();

  expect(cspViolations).toEqual([]);
});
