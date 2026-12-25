/** Runs once when a Next.js server starts: opens the database and starts the daily 9:00 AM lead hand-out timer. */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs" || process.env.NEXT_PHASE === "phase-production-build") return;
  const { getDb } = await import("@/lib/db");
  await getDb().catch((e) => console.error("[db] startup", e));
  const { startDailyAutoAssign } = await import("@/lib/auto-assign");
  startDailyAutoAssign();
}
