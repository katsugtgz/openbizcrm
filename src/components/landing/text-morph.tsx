"use client";

import { useEffect, useState } from "react";
import { cn } from "cn";

interface TextMorphProps {
  /** Kata yang diputar; minimal 2 agar ada efek morph. */
  words: string[];
  /** Jeda antar kata dalam milidetik. */
  intervalMs?: number;
  className?: string;
}

/**
 * Efek text-morph ala torph TextMorph tanpa dependensi baru (torph tidak
 * ada di package.json, jadi ini implementasi CSS + View Transitions API).
 * Satu-satunya gerak otomatis di landing: menukar kata
 * dengan enter-animation blur/geser, dibungkus startViewTransition bila ada.
 * Diam (kata pertama) saat prefers-reduced-motion.
 */
export function TextMorph({
  words,
  intervalMs = 2800,
  className,
}: TextMorphProps) {
  const [index, setIndex] = useState(0);

  useEffect(() => {
    if (words.length < 2 || intervalMs <= 0) return;
    // Guard typeof: jsdom dan peramban lama tidak punya matchMedia.
    if (
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      return;
    }
    const id = window.setInterval(() => {
      const next = () => setIndex((i) => (i + 1) % words.length);
      const doc = document as Document & {
        startViewTransition?: (callback: () => void) => void;
      };
      if (typeof doc.startViewTransition === "function") {
        doc.startViewTransition(next);
      } else {
        next();
      }
    }, intervalMs);
    return () => window.clearInterval(id);
  }, [words.length, intervalMs]);

  return (
    <span
      className={cn("landing-text-morph", className)}
      aria-live="polite"
      aria-atomic="true"
    >
      <style>{TEXT_MORPH_CSS}</style>
      <span key={index} className="landing-text-morph-word">
        {words[index] ?? words[0]}
      </span>
    </span>
  );
}

const TEXT_MORPH_CSS = `
.landing-text-morph {
  display: inline-block;
}
.landing-text-morph-word {
  display: inline-block;
  animation: landing-text-morph-in 0.55s cubic-bezier(0.22, 1, 0.36, 1) both;
  will-change: opacity, transform, filter;
}
@keyframes landing-text-morph-in {
  from {
    opacity: 0;
    filter: blur(10px);
    transform: translateY(45%) scale(0.97);
  }
  to {
    opacity: 1;
    filter: blur(0);
    transform: translateY(0) scale(1);
  }
}
@media (prefers-reduced-motion: reduce) {
  .landing-text-morph-word {
    animation: none;
  }
}
`;
