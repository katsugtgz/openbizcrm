import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { render, screen, within, fireEvent } from "@testing-library/react";
import { setFakeUser } from "@/lib/auth/fake";

// AppShell me-mount CommandPalette (useRouter) — sediakan stub router;
// usePathname null = perilaku bailout Next tanpa konteks router.
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => null,
  redirect: (url: string) => {
    throw new Error(`NEXT_REDIRECT;${url}`);
  },
}));

/**
 * UI smoke checks against the public interface of the two new routes.
 * Server components are rendered directly (no router); the auth gate and
 * WorkOS branches are covered by typecheck + e2e, not here.
 */

describe("landing page CTAs", () => {
  it("links Masuk to /login and dashboard CTA to /login (signed-out reachable)", async () => {
    setFakeUser(null);
    const { default: Home } = await import("@/app/page");
    // Async server component: call and await, then render the element.
    render(await Home());
    const links = screen.getAllByRole("link", { name: "Masuk" });
    for (const link of links) {
      expect(link).toHaveAttribute("href", "/login");
    }
    const dashboard = screen.getByRole("link", { name: "Coba Dashboard" });
    expect(dashboard).toHaveAttribute("href", "/login");
    const mulai = screen.getByRole("link", { name: "Mulai Gratis" });
    expect(mulai).toHaveAttribute("href", "/login");
  }, 15_000);

  it("redirects a signed-in visitor to /dashboard", async () => {
    setFakeUser({
      id: "user_1",
      email: "budi@contoh.co.id",
      firstName: "Budi",
      lastName: "Owner",
      sessionId: "fake-session",
    });
    try {
      const { default: Home } = await import("@/app/page");
      await expect(Home()).rejects.toThrow("NEXT_REDIRECT");
    } finally {
      setFakeUser(null);
    }
  });

  it("renders pricing comparison, FAQ, and the non-affiliation disclaimer in Indonesian", async () => {
    setFakeUser(null);
    const { default: Home } = await import("@/app/page");
    render(await Home());
    expect(
      screen.getByText("Sumber terbuka · Buatan Indonesia"),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Made in Indonesia/)).not.toBeInTheDocument();
    // Pricing comparison vs Kolabo flat Rp500rb/bln.
    expect(screen.getByText("Flat Rp500rb/bulan")).toBeInTheDocument();
    // FAQ + footer disclaimer.
    expect(
      screen.getByText("Apakah OpenBizCRM terafiliasi dengan Kolabo?"),
    ).toBeInTheDocument();
    const footer = screen.getByRole("contentinfo");
    expect(
      within(footer).getByText(
        /tidak terafiliasi dengan, didukung, atau disponsori oleh Kolabo maupun Langit Solutions/,
      ),
    ).toBeInTheDocument();
  });
});

describe("dashboard", () => {
  it("renders the 4 stat cards with placeholder values and the empty activity state when signed out", async () => {
    setFakeUser(null);
    const { default: Dashboard } = await import("@/app/(app)/dashboard/page");
    render(await Dashboard());

    for (const label of [
      "Karyawan Hadir",
      "Cuti Menunggu",
      "Proyek Aktif",
      "Penjualan Bulan Ini",
    ]) {
      expect(screen.getByText(label)).toBeInTheDocument();
    }
    // Placeholder values
    expect(screen.getAllByText("—")).toHaveLength(4);
    expect(screen.getByText(/Belum ada aktivitas/)).toBeInTheDocument();
  });
});

describe("app shell", () => {
  const user = {
    id: "user_1",
    email: "budi@contoh.co.id",
    firstName: "Budi",
    lastName: "Owner",
    sessionId: "fake-session",
  };

  beforeAll(() => setFakeUser(user));
  afterAll(() => setFakeUser(null));

  it("renders all nav items, org display, and user menu with Keluar", async () => {
    const { AppShell } = await import("@/components/app-shell");

    render(
      <AppShell
        user={{ name: "Budi Owner", email: user.email, organizationId: null }}
      >
        <div>isi</div>
      </AppShell>,
    );

    const nav = screen.getByRole("navigation", { name: "Menu utama" });
    // SEMUA label NAV_ITEMS (cubic ui-smoke.test.tsx:55) — subset membuat
    // regresi link kolaborasi/bisnis lolos smoke test.
    for (const label of [
      "Dashboard",
      "Karyawan",
      "Presensi",
      "Cuti",
      "Penggajian",
      "CRM",
      "Proyek",
      "Akuntansi",
      "Faktur",
      "POS",
      "Pelatihan",
      "LMS",
      "Penilaian 360",
      "Poin Penalti",
      "Shift Kerja",
      "WFH / WFA",
      "Kunjungan",
      "Reimbursement",
      "Kantin",
      "Rekrutmen",
      "Simpan Pinjam",
      "Formulir",
      "Pengumuman",
      "Obrolan",
      "Asisten AI",
      "WhatsApp",
      "Cloud",
      "Laporan",
      "Pengaturan",
    ]) {
      expect(within(nav).getByText(label)).toBeInTheDocument();
    }
    expect(within(nav).getByText("Dashboard")).toHaveAttribute(
      "href",
      "/dashboard",
    );
    // CRM, Proyek & Pengaturan now real routes (was placeholder # before module build-out)
    expect(within(nav).getByText("CRM")).toHaveAttribute("href", "/crm");
    expect(within(nav).getByText("Proyek")).toHaveAttribute("href", "/proyek");
    expect(within(nav).getByText("Asisten AI")).toHaveAttribute(
      "href",
      "/asisten",
    );
    expect(within(nav).getByText("WhatsApp")).toHaveAttribute(
      "href",
      "/whatsapp",
    );
    expect(within(nav).getByText("Pengaturan")).toHaveAttribute(
      "href",
      "/pengaturan",
    );

    // Org display renders (cubic ui-smoke.test.tsx:59 — asserted, not assumed)
    expect(screen.getByText("Organisasi")).toBeInTheDocument();

    // User menu trigger present with accessible name
    const menuTrigger = screen.getByRole("button", {
      name: /Menu pengguna: Budi Owner/,
    });
    expect(menuTrigger).toBeInTheDocument();

    // Command palette trigger ter-mount di header (#40)
    expect(
      screen.getByRole("button", { name: "Buka pencarian cepat (Ctrl+K)" }),
    ).toBeInTheDocument();

    // Open the menu and assert the Keluar item exists
    // (cubic ui-smoke.test.tsx:92). fireEvent (no user-event dep): the radix
    // DropdownMenuTrigger opens on pointerdown.
    fireEvent.pointerDown(menuTrigger, { button: 0, ctrlKey: false });
    expect(await screen.findByText("Keluar")).toBeInTheDocument();
    // Auth gate (server layout) covered by e2e — redirect needs a router.
  });

  it("renders interactive OrgSwitcher when organizations prop is supplied", async () => {
    const { AppShell } = await import("@/components/app-shell");
    render(
      <AppShell
        user={{
          name: "Budi Owner",
          email: user.email,
          organizationId: "11111111-1111-4111-8111-111111111111",
          organizationName: "PT Contoh Sejahtera",
        }}
        activeOrgId="11111111-1111-4111-8111-111111111111"
        organizations={[
          {
            id: "11111111-1111-4111-8111-111111111111",
            name: "PT Contoh Sejahtera",
            role: "owner",
          },
          {
            id: "22222222-2222-4222-8222-222222222222",
            name: "CV Nusantara Digital",
            role: "admin",
          },
        ]}
      >
        <div>isi</div>
      </AppShell>,
    );

    const orgTrigger = screen.getByRole("button", {
      name: /Organisasi aktif: PT Contoh Sejahtera/,
    });
    expect(orgTrigger).toBeInTheDocument();
    fireEvent.pointerDown(orgTrigger, { button: 0, ctrlKey: false });
    expect(await screen.findByText("CV Nusantara Digital")).toBeInTheDocument();
  });
});
