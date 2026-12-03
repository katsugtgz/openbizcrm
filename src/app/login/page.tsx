import { Suspense } from "react";
import Link from "next/link";
import { getSignInUrl } from "@workos-inc/authkit-nextjs";
import {
  ArrowLeft,
  ArrowRight,
  ChevronRight,
  Info,
} from "lucide-react";
import { session } from "@/lib/auth";
import { redirect } from "next/navigation";
import { fakeSignInAction } from "@/app/actions/fake-sign-in";
import { BrandMark } from "@/components/brand-mark";
import { ThemeToggle } from "@/components/theme-toggle";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
} from "@/components/ui/card";
import { isWorkosConfigured } from "@/lib/auth/config";

/**
 * Local demo mode (AUTH_FAKE=1 outside production): anyone can sign in
 * without a password, so the page text must not promise an encrypted
 * session.
 */
const fakeMode =
  process.env.AUTH_FAKE === "1" && process.env.NODE_ENV !== "production";

/** Dev fixture list — same identities as src/db/seed.ts (server allowlist). */
const SEED_USERS = [
  {
    id: "seed-owner-1",
    name: "Budi Owner",
    email: "owner@contoh.co.id",
    role: "Owner",
    initials: "BO",
    variant: "info" as const,
    avatarTone: "bg-status-info-bg text-status-info-fg",
  },
  {
    id: "seed-admin-1",
    name: "Sari Admin",
    email: "admin@contoh.co.id",
    role: "Admin",
    initials: "SA",
    variant: "purple" as const,
    avatarTone: "bg-status-purple-bg text-status-purple-fg",
  },
  {
    id: "seed-member-1",
    name: "Andi Member",
    email: "member@contoh.co.id",
    role: "Member",
    initials: "AM",
    variant: "neutral" as const,
    avatarTone: "bg-status-neutral-bg text-status-neutral-fg",
  },
] as const;

/** Runtime-only: WorkOS authorization URL is uncached, per-request data. */
async function WorkosSignIn() {
  const signInUrl = await getSignInUrl();
  return (
    <Button asChild size="lg" className="w-full rounded-xl">
      <a href={signInUrl}>
        Masuk dengan WorkOS
        <ArrowRight className="size-4" aria-hidden="true" />
      </a>
    </Button>
  );
}

/** Runtime-only session gate; inside the Suspense hole with the sign-in UI. */
async function SignInBody() {
  if (!fakeMode && isWorkosConfigured()) {
    if (await session.getSession()) redirect("/dashboard");
  }

  return (
    <div className="flex flex-col gap-4">
      {!fakeMode && isWorkosConfigured() ? (
        <Suspense
          fallback={
            <Button size="lg" className="w-full rounded-xl" disabled>
              Memuat…
            </Button>
          }
        >
          <WorkosSignIn />
        </Suspense>
      ) : !fakeMode ? (
        <div className="rounded-xl border border-status-warning-border/75 bg-status-warning-bg px-4 py-3 text-left text-xs leading-relaxed text-status-warning-fg">
          Autentikasi WorkOS belum dikonfigurasi. Isi{" "}
          <code className="font-mono font-medium">WORKOS_API_KEY</code>,{" "}
          <code className="font-mono font-medium">WORKOS_CLIENT_ID</code>, dan{" "}
          <code className="font-mono font-medium">WORKOS_COOKIE_PASSWORD</code>{" "}
          di <code className="font-mono font-medium">.env</code>, atau jalankan
          mode pengembangan dengan{" "}
          <code className="font-mono font-medium">AUTH_FAKE=1</code>.
        </div>
      ) : (
        <div className="flex flex-col gap-2.5">
          <div className="flex items-center justify-between px-0.5">
            <span className="text-xs font-medium text-muted-foreground">
              Pilih akun demo
            </span>
            <Badge variant="neutral" dot title="Mode autentikasi demo lokal">
              Mode Demo
            </Badge>
          </div>
          {SEED_USERS.map((user) => (
            <form key={user.id} action={fakeSignInAction}>
              <input type="hidden" name="id" value={user.id} />
              <Button
                type="submit"
                variant="outline"
                className="group h-auto w-full justify-between rounded-xl border-border px-3.5 py-3 text-left hover:border-border-strong hover:bg-accent/55 sm:h-auto"
              >
                <span className="flex min-w-0 items-center gap-3">
                  <span
                    aria-hidden="true"
                    className={`flex size-9 shrink-0 items-center justify-center rounded-full text-xs font-semibold ${user.avatarTone}`}
                  >
                    {user.initials}
                  </span>
                  <span className="flex min-w-0 flex-col">
                    <span className="truncate text-sm font-semibold text-foreground">
                      {user.name}
                    </span>
                    <span className="truncate text-xs font-normal text-muted-foreground">
                      {user.email}
                    </span>
                  </span>
                </span>
                <span className="flex shrink-0 items-center gap-2">
                  <Badge variant={user.variant}>{user.role}</Badge>
                  <ChevronRight
                    className="size-4 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:text-foreground"
                    aria-hidden="true"
                  />
                </span>
              </Button>
            </form>
          ))}
        </div>
      )}

      <Button asChild variant="ghost" size="sm" className="w-full rounded-xl">
        <Link href="/">
          <ArrowLeft className="size-3.5" aria-hidden="true" />
          Kembali ke halaman utama
        </Link>
      </Button>
    </div>
  );
}

export default function LoginPage() {
  return (
    <div className="astryx-hero-glow flex min-h-dvh flex-col bg-background">
      <a
        href="#login-main"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-[100] focus:rounded-lg focus:bg-primary focus:px-3.5 focus:py-2 focus:text-sm focus:font-medium focus:text-primary-foreground"
      >
        Langsung ke formulir masuk
      </a>

      <header className="mx-auto flex h-16 w-full max-w-6xl items-center justify-between px-5 sm:px-6">
        <Link
          href="/"
          className="flex items-center gap-2.5 rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
        >
          <BrandMark size="md" />
          <span className="font-heading text-base font-semibold tracking-tight text-foreground">
            OpenBizCRM
          </span>
        </Link>
        <ThemeToggle />
      </header>

      <main
        id="login-main"
        tabIndex={-1}
        className="flex flex-1 flex-col items-center justify-center px-4 pt-4 pb-16 outline-none"
      >
        <Card className="w-full max-w-md rounded-3xl py-7 shadow-elevation-high">
          <CardHeader className="items-center text-center">
            <div className="mb-2 flex justify-center">
              <BrandMark size="lg" />
            </div>
            <h1 className="font-heading text-2xl font-bold tracking-tight text-card-foreground">
              Masuk ke OpenBizCRM
            </h1>
            <CardDescription className="mx-auto max-w-xs text-center text-balance">
              Satu platform terpadu untuk HRM, CRM, Akuntansi, dan kolaborasi
              tim Anda.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <Suspense
              fallback={
                <Button size="lg" className="w-full rounded-xl" disabled>
                  Memuat…
                </Button>
              }
            >
              <SignInBody />
            </Suspense>
          </CardContent>
        </Card>

        {/* No security or storage promise here: this line also shows when WorkOS
            is not configured and nobody can sign in. */}
        <p className="mt-6 inline-flex items-center gap-1.5 text-xs text-muted-foreground">
          <Info className="size-3.5 text-brand-text" aria-hidden="true" />
          {fakeMode
            ? "Mode demo: siapa pun bisa masuk tanpa kata sandi. Jangan pakai data asli."
            : "Tidak bisa masuk? Hubungi administrator organisasi Anda."}
        </p>
      </main>
    </div>
  );
}
