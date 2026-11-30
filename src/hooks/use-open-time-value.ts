import { useState } from "react";

/**
 * Nilai dari server sampai dialog pertama kali dibuka; setelah itu nilai dari
 * `read`, dibaca di event handler (bukan saat render) setiap kali dibuka, jadi
 * halaman yang terbuka lewat tengah malam tidak membawa tanggal lama.
 * State sengaja mulai dari `null` (bukan salinan prop): nilai server dipakai
 * sampai `onOpen(true)` dipanggil dari handler `onOpenChange` dialog.
 */
export function useOpenTimeValue<T>(initial: T, read: () => T) {
  const [opened, setOpened] = useState<T | null>(null);
  return {
    value: opened ?? initial,
    onOpen: (next: boolean) => {
      if (next) setOpened(read());
    },
  };
}
