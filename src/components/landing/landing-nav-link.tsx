import * as React from "react";
import Link from "next/link";

const NAV_LINK_CLASS =
  "rounded-md px-1.5 py-1 transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background";

/**
 * Tautan navigasi landing — header dan footer berbagi satu kelas hover/fokus.
 * Anchor halaman (#bagian) pakai <a> asli: next/link tidak menggulir saat hash
 * di URL sudah sama, jadi klik "Harga" untuk kedua kalinya tidak melakukan
 * apa-apa sekarang headernya sticky dan selalu terlihat.
 */
export function LandingNavLink({
  href,
  children,
}: {
  href: string;
  children: React.ReactNode;
}) {
  if (href.startsWith("#")) {
    return (
      <a href={href} className={NAV_LINK_CLASS}>
        {children}
      </a>
    );
  }
  return (
    <Link href={href} className={NAV_LINK_CLASS}>
      {children}
    </Link>
  );
}
