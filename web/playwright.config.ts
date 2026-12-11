import { defineConfig, devices } from "@playwright/test";

const baseURL = "http://127.0.0.1:4173";

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: [["list"], ["html", { outputFolder: "playwright-report", open: "never" }]],
  outputDir: "test-results",
  use: {
    baseURL,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],
  webServer: {
    command: "npm run dev -- --hostname 127.0.0.1 --port 4173",
    url: `${baseURL}/`,
    reuseExistingServer: false,
    timeout: 120_000,
    env: {
      NEXT_PUBLIC_SUPABASE_URL: `${baseURL}/mock-supabase`,
      NEXT_PUBLIC_SUPABASE_ANON_KEY: "playwright-test-anon-key",
      NEXT_PUBLIC_FLEET_API_URL: `${baseURL}/mock-api`,
      NEXT_PUBLIC_CARTO_API_KEY: process.env.CARTO_TEST_MODE === "enabled" ? "test-map-key" : "",
      ...(process.env.GOOGLE_TEST_MODE === "live" ? {} : {
        NEXT_PUBLIC_GOOGLE_MAPS_API_KEY: process.env.GOOGLE_TEST_MODE === "enabled" ? "test-google-key" : "",
      }),
    },
  },
});
