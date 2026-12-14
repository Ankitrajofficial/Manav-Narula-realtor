import { timingSafeEqual } from "node:crypto";

/**
 * The only address that may receive an admin sign-in code.
 * Hardcoded on purpose: ADMIN_MANAV_EMAIL and the other admin env vars cannot add or replace it.
 */
export const PRIMARY_ADMIN_EMAIL = "realtormanavnarula@gmail.com";

/** True only for that address. Equal byte length is compared in constant time; any other length is not it. */
export function isPrimaryAdminEmail(email: string | null | undefined): boolean {
  const a = Buffer.from(PRIMARY_ADMIN_EMAIL);
  const b = Buffer.from(String(email ?? "").trim().toLowerCase());
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}
