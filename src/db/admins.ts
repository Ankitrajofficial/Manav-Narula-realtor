import { randomBytes } from "node:crypto";
import { hashPassword } from "@/lib/password";
import { isPrimaryAdminEmail, PRIMARY_ADMIN_EMAIL } from "@/lib/primary-admin";

interface Client { query<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<{ rows: T[] }> }

/**
 * Komal's admin account is created from ADMIN_KOMAL_EMAIL / ADMIN_KOMAL_TEMP_PASSWORD.
 * Manav's env slot (ADMIN_MANAV_EMAIL / ADMIN_MANAV_TEMP_PASSWORD) is still provisioned once when those are set,
 * but it is not the OTP allow-list. The address that signs in with an email code is PRIMARY_ADMIN_EMAIL,
 * enforced on every start by ensurePrimaryAdmin, whether or not the env vars are set.
 * Env-provisioned accounts other than that address still use a temporary password (must_reset).
 * Manav's env slot takes over the seeded demo admin so his history is kept.
 */
const SLOTS = [
  { key: "manav", name: "Manav Narula", emailVar: "ADMIN_MANAV_EMAIL", passwordVar: "ADMIN_MANAV_TEMP_PASSWORD", legacyEmail: "admin@manavnarularealtor.com" },
  { key: "komal", name: "Komal", emailVar: "ADMIN_KOMAL_EMAIL", passwordVar: "ADMIN_KOMAL_TEMP_PASSWORD", legacyEmail: null },
];

export async function ensureAdmins(db: Client) {
  const row = (await db.query<{ value: Record<string, boolean> }>("SELECT value FROM settings WHERE key = 'admin_bootstrap'")).rows[0];
  const done: Record<string, boolean> = row?.value ?? {};
  let changed = false;
  for (const s of SLOTS) {
    if (done[s.key]) continue;
    const email = process.env[s.emailVar]?.trim().toLowerCase();
    const password = process.env[s.passwordVar]?.trim();
    const otpAdmin = !!email && isPrimaryAdminEmail(email);
    if (!email || (!otpAdmin && !password)) {
      console.warn(`[db] ${s.emailVar} / ${s.passwordVar} not set; the ${s.name} admin account was not created`);
      continue;
    }
    if (!otpAdmin && password!.length < 8) {
      console.warn(`[db] ${s.passwordVar} must be at least 8 characters; the ${s.name} admin account was not created`);
      continue;
    }
    // The OTP admin never keeps the env temporary password; a random hash fills the required column.
    const passwordHash = otpAdmin ? hashPassword(randomBytes(32).toString("hex")) : hashPassword(password!);
    const mustReset = !otpAdmin;
    const existing = (await db.query<{ id: number }>("SELECT id FROM users WHERE lower(email) = $1", [email])).rows[0];
    const legacy = s.legacyEmail ? (await db.query<{ id: number }>("SELECT id FROM users WHERE lower(email) = $1 AND role = 'admin'", [s.legacyEmail])).rows[0] : undefined;
    let id: number;
    if (existing) {
      id = existing.id;
      await db.query("UPDATE users SET role = 'admin', status = 'active', must_reset = CASE WHEN $2 THEN must_reset ELSE false END WHERE id = $1", [id, mustReset]);
    } else if (legacy) {
      id = legacy.id;
      await db.query("UPDATE users SET name = $1, email = $2, password_hash = $3, must_reset = $4, role = 'admin', status = 'active' WHERE id = $5", [s.name, email, passwordHash, mustReset, id]);
    } else {
      id = (await db.query<{ id: number }>("INSERT INTO users (name, email, role, status, password_hash, must_reset) VALUES ($1, $2, 'admin', 'active', $3, $4) RETURNING id", [s.name, email, passwordHash, mustReset])).rows[0].id;
    }
    await db.query("INSERT INTO audit_log (user_id, action, entity, entity_id, details) VALUES (NULL, 'provision_admin', 'user', $1, $2::jsonb)", [String(id), JSON.stringify({ name: s.name, email, from: existing ? "existing account" : legacy ? "seeded admin" : "new" })]);
    done[s.key] = true;
    changed = true;
    console.log(`[db] admin account ready for ${s.name} <${email}> (${otpAdmin ? "sign-in is an email code" : "temporary password must be changed at first sign-in"})`);
  }
  if (changed) await db.query("INSERT INTO settings (key, value) VALUES ('admin_bootstrap', $1::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()", [JSON.stringify(done)]);
}

/**
 * realtormanavnarula@gmail.com is the admin account that signs in with an email code.
 * Runs on every start, after the env provisioning, and does not read ADMIN_MANAV_EMAIL.
 * Creates the account when it is missing (taking over the seeded demo admin so that password stops working),
 * or promotes the existing row to an active admin with no forced password change.
 */
export async function ensurePrimaryAdmin(db: Client) {
  const email = PRIMARY_ADMIN_EMAIL;
  const existing = (await db.query<{ id: number; role: string; status: string; must_reset: boolean }>(
    "SELECT id, role, status, must_reset FROM users WHERE lower(email) = $1",
    [email],
  )).rows[0];
  if (existing) {
    if (existing.role === "admin" && existing.status === "active" && existing.must_reset === false) return;
    await db.query("UPDATE users SET role = 'admin', status = 'active', must_reset = false WHERE id = $1", [existing.id]);
    await db.query("INSERT INTO audit_log (user_id, action, entity, entity_id, details) VALUES (NULL, 'provision_admin', 'user', $1, $2::jsonb)", [String(existing.id), JSON.stringify({ email, from: "primary admin email" })]);
    console.log(`[db] ${email} is the admin account (sign-in is an email code)`);
    return;
  }
  const legacy = (await db.query<{ id: number }>("SELECT id FROM users WHERE lower(email) = 'admin@manavnarularealtor.com' AND role = 'admin'")).rows[0];
  const passwordHash = hashPassword(randomBytes(32).toString("hex"));
  let id: number;
  let from: string;
  if (legacy) {
    id = legacy.id;
    from = "seeded admin";
    await db.query("UPDATE users SET name = $1, email = $2, password_hash = $3, must_reset = false, role = 'admin', status = 'active' WHERE id = $4", ["Manav Narula", email, passwordHash, id]);
  } else {
    from = "new";
    id = (await db.query<{ id: number }>("INSERT INTO users (name, email, role, status, password_hash, must_reset) VALUES ($1, $2, 'admin', 'active', $3, false) RETURNING id", ["Manav Narula", email, passwordHash])).rows[0].id;
  }
  await db.query("INSERT INTO audit_log (user_id, action, entity, entity_id, details) VALUES (NULL, 'provision_admin', 'user', $1, $2::jsonb)", [String(id), JSON.stringify({ name: "Manav Narula", email, from })]);
  console.log(`[db] admin account ready for Manav Narula <${email}> (sign in with an email code)`);
}
