import { PublicReviewView } from "./public-review-view";

export const metadata = { title: "Penilaian" };

/** Halaman publik runtime (DB + searchParams): blocking, bukan shell statis. */
export const instant = false;

/**
 * Halaman publik penilaian lewat slug form aktif + token assignment
 * (?a=<assignmentId>). Tanpa login; field dirender sesuai definisi form.
 */
export default async function PublicReviewPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ a?: string }>;
}) {
  const { slug } = await params;
  const { a: assignmentId } = await searchParams;
  return <PublicReviewView slug={slug} assignmentId={assignmentId} />;
}
