import { redirect } from "next/navigation";
import { session } from "@/lib/auth";
import { isWorkosConfigured } from "@/lib/auth/config";
import { LandingPage } from "@/components/landing/landing-page";

/**
 * Landing satu halaman untuk pengunjung keluar; pengunjung yang sudah
 * masuk diarahkan ke dasbor. Pola gate sesi mengikuti
 * src/app/login/page.tsx: cabang WorkOS hanya membaca sesi saat
 * isWorkosConfigured(), cabang fake (dev/tes AUTH_FAKE=1) membaca sesi
 * fake, dan konfigurasi WorkOS yang belum lengkap merender landing
 * (tidak pernah throw dari adapter).
 */
export default async function Home() {
  const fakeMode =
    process.env.AUTH_FAKE === "1" && process.env.NODE_ENV !== "production";
  if (fakeMode) {
    if (await session.getSession()) redirect("/dashboard");
  } else if (isWorkosConfigured()) {
    if (await session.getSession()) redirect("/dashboard");
  }
  return <LandingPage />;
}
