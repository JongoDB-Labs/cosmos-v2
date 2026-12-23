"use client";

import { useEffect, useState } from "react";

/**
 * While `on`, re-render the caller once a minute (USMCPO-87). For a panel
 * that reads the clock in render and must stay current on a page left open.
 * A minute is invisible next to the whole days it is used for.
 */
export function useMinuteTick(on: boolean): void {
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!on) return;
    const id = setInterval(() => setTick((n) => n + 1), 60_000);
    return () => clearInterval(id);
  }, [on]);
}
