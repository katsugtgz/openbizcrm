import { defineConfig, devices } from "@playwright/test";

// Smoke e2e shell (story 89): login -> konteks org -> buat karyawan.
// Prasyarat: Postgres live + seed (bun run db:push && bun run db:seed).
// Server dev dijalankan di bawah Node (Next tidak boleh jalan di runtime
// Bun — lihat .github/workflows/ci.yml) dengan AUTH_FAKE=1 sehingga login
// memakai tombol seed tanpa WorkOS. E2E_BASE_URL menunjuk ke server
// eksternal dan melewatkan webServer (untuk CI yang boot server sendiri).
const baseURL = process.env.E2E_BASE_URL ?? "http://localhost:3000";

export default defineConfig({
  testDir: "./",
  testMatch: "**/*.spec.ts",
  timeout: 90_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? "github" : "list",
  use: {
    baseURL,
    trace: "retain-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: process.env.E2E_BASE_URL
    ? undefined
    : {
        // cwd webServer = direktori config (e2e/) — naik ke root dulu.
        command: "cd .. && npx --no-install next dev -p 3000",
        url: baseURL,
        timeout: 180_000,
        reuseExistingServer: !process.env.CI,
        env: { AUTH_FAKE: "1" },
      },
});
