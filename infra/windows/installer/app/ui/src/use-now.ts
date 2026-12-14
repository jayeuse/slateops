import { useEffect, useState } from "react";

/** Ticks once a second from a base, for elapsed-time text. */
export function useNow(enabled: boolean, fromSeconds: number): number {
  const [extra, setExtra] = useState(0);
  const [base, setBase] = useState(fromSeconds);
  // Render-phase reset when the base changes (screen change).
  if (base !== fromSeconds) {
    setBase(fromSeconds);
    setExtra(0);
  }
  useEffect(() => {
    if (!enabled) return;
    const timer = setInterval(() => {
      setExtra((prev) => prev + 1);
    }, 1000);
    return () => {
      clearInterval(timer);
    };
  }, [enabled]);
  return base + extra;
}
