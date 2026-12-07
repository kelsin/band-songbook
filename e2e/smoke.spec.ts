// End-to-end smoke test against the real Docker image (see e2e/run.sh): sign in through the
// OIDC stub, claim admin with the setup token on the finish-sign-in screen, create a song
// with a guitar block, see the staff and then the tab, sync, go offline, reload, and still
// read the song. Then a second identity joins through an invite link.
import { expect, test } from "@playwright/test";

const SETUP_TOKEN = process.env.SONGBOOK_SETUP_TOKEN ?? "";
const STUB_URL = process.env.E2E_STUB_URL ?? "https://localhost:9443";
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
  "## Keys",
  "```ly piano",
  "\\new PianoStaff << \\new Staff { c'4 } \\new Staff { \\clef bass c4 } >>",
  "```",
  "",
].join("\n");

test("claim admin, create a song, read it offline, invite a member", async ({ page, context, browser }) => {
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

  // First visit: no session, so the app signs in through the OIDC stub (which approves at
  // once) and lands on the finish-sign-in screen, where the setup token makes us admin.
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Finish signing in" })).toBeVisible();
  const tokenField = page.getByLabel("Setup token");
  await tokenField.fill("wrong-token-wrong-token-wrong-token-0000");
  await page.getByRole("button", { name: "Become admin" }).click();
  await expect(page.getByRole("alert")).toHaveText("That setup token is not correct.");
  await tokenField.fill(SETUP_TOKEN);
  await page.getByRole("button", { name: "Become admin" }).click();
  await expect(page.getByRole("link", { name: "Admin" })).toBeVisible();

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
  const notation = page.locator(".svg svg").first(); // the guitar block
  // The piano block (a full-LilyPond PianoStaff, rendered by the renderer service) shows up too.
  await expect(page.locator(".svg svg")).toHaveCount(2);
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
  const offlineStaff = await notation.innerHTML();
  await tabButton.click();
  await expect(tabButton).toHaveAttribute("aria-pressed", "true");
  await expect(notation).toBeVisible();
  expect(await notation.innerHTML()).not.toBe(offlineStaff);
  expect(cspViolations).toEqual([]);

  // Back online: the admin creates an invite link, and a second identity joins with it.
  await context.setOffline(false);
  await page.goto("/admin");
  await page.getByRole("button", { name: "Create invite link" }).click();
  const inviteUrl = await page.getByLabel("Invite link").inputValue();
  expect(inviteUrl).toMatch(/\/invite\/[^/]+$/);

  const who = await context.request.post(`${STUB_URL}/e2e/identity`, { data: { sub: "e2e-member", name: "E2E Member" } });
  expect(who.status()).toBe(204);
  const member = await browser.newContext({ ignoreHTTPSErrors: true });
  try {
    const page2 = await member.newPage();
    page2.on("console", (msg) => {
      if (/Content Security Policy/i.test(msg.text())) cspViolations.push(msg.text());
    });
    await page2.goto(inviteUrl);
    await expect(page2.getByRole("navigation")).toContainText(/1 song\s*· synced/);
    await expect(page2.getByRole("link", { name: "Admin" })).toHaveCount(0);
    await expect(page2.getByRole("link", { name: TITLE })).toBeVisible();
  } finally {
    await member.close();
  }
  expect(cspViolations).toEqual([]);
});
