import "server-only";
import { after } from "next/server";

/** Runs after the response when there is one, and immediately otherwise (timers, scripts). Never throws to the caller. */
export function afterWork(label: string, fn: () => Promise<unknown>) {
  const run = () => fn().catch((e) => console.error(`[${label}]`, e));
  try { after(run); } catch { void run(); }
}
