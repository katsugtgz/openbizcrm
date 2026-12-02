import type { KeyboardCoordinateGetter } from "@dnd-kit/core";

/** Tombol panah: kanan/bawah = tahap berikutnya, kiri/atas = tahap sebelumnya. */
const ARROW_STEP: Record<string, 1 | -1> = {
  ArrowRight: 1,
  ArrowDown: 1,
  ArrowLeft: -1,
  ArrowUp: -1,
};

/**
 * Gerak keyboard dnd-kit: satu tekan panah melompatkan kartu ke kolom tahap
 * tetangga (urutan sama dengan urutan kolom di papan), bukan menggeser 25 px
 * seperti bawaan. Sesuai instruksi pembaca layar "panah untuk pindah tahap".
 * Kartu mempertahankan posisinya di dalam kolom; di tahap pinggir kartu diam.
 */
export function stageJumpCoordinateGetter(
  stageIds: string[],
): KeyboardCoordinateGetter {
  return (event, { context, currentCoordinates }) => {
    const step = ARROW_STEP[event.code];
    if (!step) return undefined;
    // Panah ditangani di sini: halaman tidak boleh ikut menggulir.
    event.preventDefault();
    const current = stageIds.indexOf(String(context.over?.id));
    const target = current + step;
    if (current < 0 || target < 0 || target >= stageIds.length) {
      return undefined;
    }
    const currentRect = context.droppableRects.get(stageIds[current]);
    const targetRect = context.droppableRects.get(stageIds[target]);
    if (!currentRect || !targetRect) return undefined;
    return {
      x: currentCoordinates.x + targetRect.left - currentRect.left,
      y: currentCoordinates.y + targetRect.top - currentRect.top,
    };
  };
}
