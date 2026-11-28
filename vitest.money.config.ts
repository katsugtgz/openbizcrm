import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Gate cakupan modul uang (stories 88): payroll + accounting >= 90%.
// Dijalankan via `bun run test:coverage:money` dan di CI sebagai job
// terpisah — gagal bila cakupan modul uang turun di bawah threshold.
//
// Hanya modul murni (pure calculation, tanpa DB) yang di-gate di sini:
// service.ts dikecualikan karena butuh Postgres (RUN_DB_TESTS=1) — ia
// tetap tercakup lewat suite global `test:coverage` di CI.
export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  test: {
    environment: "node",
    include: ["src/lib/payroll/*.test.ts", "src/lib/accounting/*.test.ts"],
    exclude: [
      "node_modules/**",
      // Butuh Postgres live — jalan di suite global CI, bukan gate uang.
      "src/**/*.integration.test.ts",
      "vitest.money.config.ts",
    ],
    coverage: {
      provider: "v8",
      include: [
        "src/lib/payroll/engine.ts",
        "src/lib/payroll/reference-tables.ts",
        "src/lib/accounting/engine.ts",
      ],
      thresholds: {
        lines: 90,
        branches: 90,
        functions: 90,
        statements: 90,
      },
    },
  },
});
