import { defineConfig, devices } from "@playwright/test";

// Run through e2e/run.sh, which builds and starts the container and the OIDC stub first.
export default defineConfig({
  testDir: ".",
  timeout: 120_000,
  retries: 0,
  reporter: "list",
  use: {
    baseURL: process.env.E2E_BASE_URL ?? "http://localhost:3000",
    // The OIDC stub uses a throwaway self-signed certificate.
    ignoreHTTPSErrors: true,
    trace: "retain-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
});
