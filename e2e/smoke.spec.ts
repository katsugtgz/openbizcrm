import { test, expect } from "@playwright/test";

// Smoke shell: login (AUTH_FAKE) -> dashboard -> buat karyawan.
// Pembuatan org tidak punya UI di repo ini — org + seed-owner-1 berasal
// dari `bun run db:seed`, dan menjangkau /karyawan/baru (guard
// resolveSessionIds + requireOrgRole) membuktikan konteks org aktif.
// Gagal eksplisit (bukan skip) bila mode fake tidak aktif.
test("smoke: login -> dashboard org -> karyawan baru", async ({ page }) => {
  await page.goto("/login");
  const ownerButton = page.getByRole("button", { name: /Budi Owner/ });
  await expect(
    ownerButton,
    "AUTH_FAKE=1 aktif: tombol seed 'Budi Owner' harus ada di /login",
  ).toBeVisible({ timeout: 15_000 });
  await ownerButton.click();

  await expect(page).toHaveURL(/\/dashboard/);
  await expect(page.getByRole("heading", { name: "Dashboard" })).toBeVisible();

  await page.goto("/karyawan/baru");
  await expect(
    page.getByRole("heading", { name: "Karyawan Baru" }),
  ).toBeVisible();

  const stamp = Date.now().toString(36);
  const employeeNo = `E2E-${stamp}`;
  const name = `E2E Smoke ${stamp}`;
  await page.getByLabel("No. Karyawan").fill(employeeNo);
  await page.getByLabel("Nama").fill(name);
  await page.getByLabel("Gaji Pokok (Rp/bulan)").fill("5000000");
  await page.getByRole("button", { name: "Tambah" }).click();

  await expect(page).toHaveURL(/\/karyawan\?ok=/);
  // Cocokkan teks link, bukan nama aksesibel: link "Edit <nama>" di kolom aksi
  // juga memuat nama karyawan, sehingga getByRole("link", { name }) ambigu.
  await expect(page.getByRole("link").filter({ hasText: name })).toBeVisible();
});
