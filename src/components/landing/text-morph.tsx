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
 * Efek text-morph ringan berbasis CSS keyframe (tanpa document.startViewTransition
 * root-level yang menggeser seluruh viewport). Diam pada kata pertama saat
 * prefers-reduced-motion aktif.
 */
export function TextMorph({
  words,
  intervalMs = 2800,
  className,
}: TextMorphProps) {
  const [index, setIndex] = useState(0);

  useEffect(() => {
    if (words.length < 2 || intervalMs <= 0) return;
    if (
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      return;
    }
    const id = window.setInterval(() => {
      setIndex((i) => (i + 1) % words.length);
    }, intervalMs);
    return () => window.clearInterval(id);
  }, [words.length, intervalMs]);

  return (
    <span className={cn("landing-text-morph", className)}>
      <span key={index} className="landing-text-morph-word">
        {words[index] ?? words[0]}
      </span>
    </span>
  );
}
