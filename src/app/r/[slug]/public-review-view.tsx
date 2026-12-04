import { getFormBySlug, verifyAssignmentToken } from "@/lib/review/service";
import { checkPublicThrottle } from "@/lib/rate-limit";
import { PublicSubmit } from "./public-submit";

function InvalidLinkNotice() {
  return (
    <main className="mx-auto max-w-xl space-y-6 px-4 py-10">
      <p className="text-sm text-muted-foreground">
        Tautan tidak lengkap atau tidak valid: token penilai tidak ditemukan.
        Minta tautan personal (?a=…) dari admin Anda.
      </p>
    </main>
  );
}

/**
 * Tampilan publik penilaian bersama untuk rute /r/[slug] dan alias /f/[slug].
 * Tanpa login; akses dibuka hanya bila form aktif dan token ?a= terikat ke
 * form tersebut (mencegah kebocoran form lintas-org maupun oracle slug).
 */
export async function PublicReviewView({
  slug,
  assignmentId,
}: {
  slug: string;
  assignmentId?: string;
}) {
  // Tanpa token tak ada DB yang disentuh — jangan bakar budget throttle
  // (cubic pr10 r2: tokenless flood bisa menghabiskan backstop global dan
  // memblokir penilai sah). Throttle hanya untuk request ber-token.
  if (!assignmentId) {
    return <InvalidLinkNotice />;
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
    return <InvalidLinkNotice />;
  }
  // Judul/deskripsi/field hanya dibuka dengan token penilai yang valid
  // untuk form ini — slug polos tanpa token tidak boleh membocorkan
  // form aktif lintas-org (bughunt app:3).
  const tokenOk = await verifyAssignmentToken(
    assignmentId,
    form.id,
    form.orgId,
  );
  if (!tokenOk) {
    return <InvalidLinkNotice />;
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
      <PublicSubmit
        slug={slug}
        assignmentId={assignmentId}
        fields={form.fields}
      />
    </main>
  );
}
