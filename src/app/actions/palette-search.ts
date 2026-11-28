"use server";

import { redirect } from "next/navigation";
import { session } from "@/lib/auth";
import { resolveSessionIds } from "@/lib/auth/ids";
import { searchPaletteRecords } from "@/lib/palette/search";
import type { PaletteItem } from "@/lib/palette/filter";

/**
 * Pencarian palette global (pola sign-out): aksi server di luar route agar
 * bisa diimpor komponen klien mana pun. Gagal cari = daftar kosong
 * (UX ketik-tanpa-ledakan), kecuali gate auth yang tetap redirect.
 */
export async function searchPaletteAction(
  query: string,
): Promise<PaletteItem[]> {
  const user = await session.getSession();
  if (!user) redirect("/login");
  const ids = await resolveSessionIds(user);
  if (!ids) redirect("/dashboard");
  try {
    return await searchPaletteRecords(ids.userId, ids.orgId, query);
  } catch (error) {
    console.error("[palette] pencarian gagal:", error);
    return [];
  }
}
