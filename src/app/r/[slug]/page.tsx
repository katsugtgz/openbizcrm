import { isUuid } from "@/app/api/_lib/guards";
import { getFormBySlug } from "@/lib/review/service";
import { checkPublicThrottle, verifyAssignmentToken } from "./guard";
import { PublicSubmit } from "./public-submit";

export const metadata = { title: "Penilaian" };

/** Halaman publik runtime (DB + searchParams): blocking, bukan shell statis. */
export const instant = false;

/**
 * Halaman publik penilaian lewat slug form aktif + publicToken assignment
 * (?a=<publicToken>). Tanpa login; field dirender sesuai definisi form.
 */
export default async function PublicReviewPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ a?: string | string[] }>;
}) {
  const { slug } = await params;
  const { a: publicToken } = await searchParams;
  // Tanpa token (atau token bukan UUID tunggal) tak ada DB yang disentuh —
  // jangan bakar budget throttle atau polusi globalBackstopBuckets (M38).
  if (typeof publicToken !== "string" || !isUuid(publicToken)) {
    return (
      <main className="mx-auto max-w-xl space-y-6 px-4 py-10">
        <p className="text-sm text-muted-foreground">
          Tautan tidak lengkap atau tidak valid: token penilai tidak ditemukan.
          Minta tautan personal (?a=…) dari admin Anda.
        </p>
      </main>
    );
  }
  // Throttle brute-force slug/token (bughunt app:17) — sebelum DB: per
  // requester per slug + backstop global per slug (cubic pr10 r:25).
  if (
    !(await checkPublicThrottle(
      `public-form:${slug}`,
      60,
      `public-form-global:${slug}`,
      600,
    ))
  ) {
    return (
      <main className="mx-auto max-w-xl space-y-6 px-4 py-10">
        <p className="text-sm text-muted-foreground">
          Terlalu banyak permintaan. Coba lagi sebentar.
        </p>
      </main>
    );
  }
  const form = await getFormBySlug(slug);
  // Slug tak dikenal/nonaktif: respons generik SAMA seperti token salah
  // (cubic pr10 r:51) — notFound() di sini menjadi oracle eksistensi slug.
  if (!form || form.status !== "active") {
    return (
      <main className="mx-auto max-w-xl space-y-6 px-4 py-10">
        <p className="text-sm text-muted-foreground">
          Tautan tidak lengkap atau tidak valid: token penilai tidak ditemukan.
          Minta tautan personal (?a=…) dari admin Anda.
        </p>
      </main>
    );
  }
  // Judul/deskripsi/field hanya dibuka dengan publicToken penilai yang valid
  // untuk form ini — slug polos tanpa token tidak boleh membocorkan
  // form aktif lintas-org (bughunt app:3 / M3).
  const tokenOk = await verifyAssignmentToken(publicToken, form.id, form.orgId);
  if (!tokenOk) {
    return (
      <main className="mx-auto max-w-xl space-y-6 px-4 py-10">
        <p className="text-sm text-muted-foreground">
          Tautan tidak lengkap atau tidak valid: token penilai tidak ditemukan.
          Minta tautan personal (?a=…) dari admin Anda.
        </p>
      </main>
    );
  }

  return (
    <main className="mx-auto max-w-xl space-y-6 px-4 py-10">
      <div>
        <h1 className="text-2xl font-semibold">{form.title}</h1>
        {form.description && (
          <p className="mt-1 text-sm text-muted-foreground">
            {form.description}
          </p>
        )}
      </div>
      <PublicSubmit slug={slug} token={publicToken} fields={form.fields} />
    </main>
  );
}
