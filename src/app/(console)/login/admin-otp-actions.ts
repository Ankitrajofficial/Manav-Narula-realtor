"use server";
import { randomBytes } from "node:crypto";
import { headers } from "next/headers";
import { clientIp, tooMany } from "@/lib/rate-limit";
import { redirect } from "@/lib/nav";
import { one, q } from "@/lib/db";
import { hashPassword, verifyPassword } from "@/lib/password";
import { audit } from "@/lib/records";
import { adminSignInEmail, mailConfigured, sendMail } from "@/lib/mailer";
import { randomPin } from "@/lib/pin";
import { startSession } from "@/lib/auth";

/** How long a code works, how many wrong entries burn it, and how often a new one can be sent. */
const CODE_MINUTES = 10;
const MAX_TRIES = 5;
const HOURLY_CAP = 10;
const COOLDOWN_SECONDS = 30;
/** Checked when there is no live code, so a miss takes as long as a hit. */
const DUMMY_CODE_HASH = hashPassword(randomBytes(16).toString("hex"));

export interface AdminOtpState { step?: "code"; email?: string; error?: string; notice?: string }

const noticeFor = (email: string): AdminOtpState => ({
  step: "code",
  email,
  notice: `If ${email} is a staff account, a code is on its way. Check spam too. It expires in ${CODE_MINUTES} minutes and works once. Another code can be sent after ${COOLDOWN_SECONDS} seconds.`,
});

const validEmail = (email: string) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email);
const safeMailError = (error: string) => error.replace(/https?:\/\/\S+/gi, "the mail service").slice(0, 180);
const homeFor = (role: string) => (role === "admin" ? "/admin" : "/employee");

export async function adminOtpAction(_prev: AdminOtpState, fd: FormData): Promise<AdminOtpState> {
  const intent = String(fd.get("intent") ?? "send");
  if (intent === "reset") return {};
  if (intent === "verify") return verifyCode(fd);
  return sendCode(fd);
}

/**
 * Emails a sign-in code to any active staff account. Blocked, inactive, and unknown addresses get the same
 * notice and no email.
 */
async function sendCode(fd: FormData): Promise<AdminOtpState> {
  const email = String(fd.get("email") ?? "").trim().toLowerCase().slice(0, 200);
  const resend = fd.get("resend") === "1";
  const held = (error: string): AdminOtpState => (resend ? { step: "code", email, error, notice: noticeFor(email).notice } : { email, error });
  if (!validEmail(email)) return held("Enter a valid email address.");
  if (tooMany(`admin-otp-send:${clientIp(await headers())}`, 20, 15 * 60_000)) {
    return held("Too many sign-in tries. Wait a few minutes and try again.");
  }

  const row = await one<{ id: number; name: string; email: string; role: string; status: string }>(
    "SELECT id, name, email, role, status FROM users WHERE lower(email) = $1",
    [email],
  );
  const staff = row?.status === "active" ? row : null;
  if (!staff) {
    // Match the work done for a real send (one password hash) so a miss is not obviously faster.
    hashPassword(randomPin());
    return noticeFor(email);
  }

  const recent = await one<{ recent: number; hour: number }>(
    `SELECT count(*) FILTER (WHERE created_at > now() - interval '30 seconds')::int AS recent, count(*)::int AS hour
     FROM admin_login_codes WHERE user_id = $1 AND created_at > now() - interval '1 hour'`,
    [staff.id],
  );
  // Still inside the cooldown or the hourly cap: say the same thing, and leave the previous code in place.
  if (recent && (recent.recent > 0 || recent.hour >= HOURLY_CAP)) return noticeFor(email);

  if (!mailConfigured()) {
    await audit(staff.id, "otp_failed", "user", staff.id, { reason: "mail not connected" });
    return held("Email is not connected on this server, so a sign-in code cannot be sent.");
  }

  const code = randomPin();
  await q("UPDATE admin_login_codes SET used_at = now() WHERE user_id = $1 AND used_at IS NULL", [staff.id]);
  const inserted = await one<{ id: number }>(
    "INSERT INTO admin_login_codes (user_id, code_hash, expires_at) VALUES ($1, $2, now() + make_interval(mins => $3)) RETURNING id",
    [staff.id, hashPassword(code), CODE_MINUTES],
  );
  const res = await sendMail(adminSignInEmail({ name: staff.name, email: staff.email, code, minutes: CODE_MINUTES }));
  if (!res.ok) {
    // A failed send is removed so it does not count toward the cooldown or the hourly cap.
    if (inserted) await q("DELETE FROM admin_login_codes WHERE id = $1", [inserted.id]);
    await audit(staff.id, "otp_failed", "user", staff.id, { reason: "mail", error: safeMailError(res.error) });
    return held(`The code could not be emailed (${safeMailError(res.error)}). Try again in a minute.`);
  }
  await audit(staff.id, "otp_sent", "user", staff.id, {});
  return noticeFor(email);
}

async function verifyCode(fd: FormData): Promise<AdminOtpState> {
  const email = String(fd.get("email") ?? "").trim().toLowerCase().slice(0, 200);
  const code = String(fd.get("code") ?? "").replace(/\D/g, "");
  const wrong = (error = "That code is wrong or has expired. Request a new one."): AdminOtpState => ({
    step: "code",
    email,
    notice: noticeFor(validEmail(email) ? email : "").notice,
    error,
  });
  if (!validEmail(email)) return { error: "Enter a valid email address." };
  if (tooMany(`admin-otp-try:${clientIp(await headers())}`, 30, 15 * 60_000)) {
    return wrong("Too many tries. Wait a few minutes and request a new code.");
  }

  const row = await one<{ id: number; user_id: number; code_hash: string; role: string }>(
    `SELECT c.id, c.user_id, c.code_hash, u.role FROM admin_login_codes c
     JOIN users u ON u.id = c.user_id
     WHERE lower(u.email) = $1 AND u.status = 'active'
       AND c.used_at IS NULL AND c.expires_at > now()
     ORDER BY c.created_at DESC LIMIT 1`,
    [email],
  );
  // Count the try before comparing, so several tries at once cannot slip past the limit. A wrong-length code does not count.
  let claimed = false;
  if (row && code.length === 6) {
    const claim = await one<{ id: number }>(
      `UPDATE admin_login_codes SET attempts = attempts + 1,
         used_at = CASE WHEN attempts + 1 >= $2 THEN now() ELSE used_at END
       WHERE id = $1 AND used_at IS NULL AND attempts < $2 RETURNING id`,
      [row.id, MAX_TRIES],
    );
    claimed = !!claim;
  }
  const matches = verifyPassword(code.length === 6 ? code : "000000", row?.code_hash ?? DUMMY_CODE_HASH);
  if (!row || code.length !== 6 || !claimed || !matches) {
    const reason = !row || code.length !== 6 ? "wrong_or_expired" : !claimed ? "too_many_attempts" : "wrong_code";
    const userId = row?.user_id ?? (await one<{ id: number }>("SELECT id FROM users WHERE lower(email) = $1 AND status = 'active'", [email]))?.id;
    if (userId) await audit(userId, "otp_failed", "user", userId, { reason });
    return wrong();
  }

  // Re-read the account and open their own console. An email code does not force a PIN change.
  const account = await one<{ id: number; role: string; status: string }>(
    "SELECT id, role, status FROM users WHERE id = $1",
    [row.user_id],
  );
  if (!account || account.status !== "active") {
    await q("UPDATE admin_login_codes SET used_at = now() WHERE id = $1", [row.id]);
    if (account) await audit(account.id, "otp_failed", "user", account.id, { reason: "inactive" });
    return wrong();
  }

  await q("UPDATE admin_login_codes SET used_at = now() WHERE user_id = $1 AND used_at IS NULL", [account.id]);
  await startSession(account.id, "otp");
  await audit(account.id, "otp_verified", "user", account.id, { role: account.role });
  await audit(account.id, "login", "user", account.id, { method: "otp" });
  redirect(homeFor(account.role));
}
