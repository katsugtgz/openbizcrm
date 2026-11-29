import { redirect } from "next/navigation";
import { session } from "@/lib/auth";
import { isWorkosConfigured } from "@/lib/auth/config";
import { LandingPage } from "@/components/landing/landing-page";

/**
 * Signed-in redirect gate runs on request before rendering the landing page;
 * opt out of instant-navigation prerender validation per Next.js 16 guide.
 */
export const instant = false;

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
