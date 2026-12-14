"use client";

import { useEffect, useState } from "react";

/** The current year, corrected in the browser so a page built last year never shows a stale copyright. */
export function Year({ initial }: { initial: number }) {
  const [year, setYear] = useState(initial);
  useEffect(() => setYear(new Date().getFullYear()), []);
  return <span suppressHydrationWarning>{year}</span>;
}
