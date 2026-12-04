import { PublicReviewView } from "@/app/r/[slug]/public-review-view";

export const metadata = { title: "Formulir" };

/** Public form: request-time DB lookup, blocking route (pola /r/[slug]). */
export const instant = false;

/**
 * Alias publik /f/<slug> untuk /r/<slug> (tautan formulir tanpa login).
 * Submit butuh token penilai (?a=<assignmentId>) — sama dengan /r/<slug>.
 */
export default async function PublicFormPage({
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
