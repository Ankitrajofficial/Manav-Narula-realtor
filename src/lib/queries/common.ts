import "server-only";
import { one, q } from "@/lib/db";
import { maskPhone } from "@/lib/format";
import { LOCALITY_ORDER, type LocalityOption } from "@/lib/localities";

export interface UserRow { id: number; name: string; email: string; phone: string | null; role: string; level: string | null; status: string; last_login_at: Date | null; created_at: Date }

export const listEmployees = (activeOnly = true) => q<UserRow>(`SELECT id, name, email, phone, role, level, status, last_login_at, created_at FROM users ${activeOnly ? "WHERE status = 'active'" : ""} ORDER BY role, name`);
/** Active locality names, grouped by zone order. */
export const listLocalities = async () => (await q<{ name: string }>(`SELECT l.name FROM localities l WHERE l.is_active ORDER BY ${LOCALITY_ORDER}`)).map((r) => r.name);
/** Active localities with their zone, for the searchable zone-grouped selects. */
export const listLocalityOptions = () => q<LocalityOption>(`SELECT l.name, l.zone FROM localities l WHERE l.is_active ORDER BY ${LOCALITY_ORDER}`);
export const listTags = async () => (await q<{ name: string }>("SELECT name FROM tags ORDER BY name")).map((r) => r.name);
export const listSources = async () => (await q<{ name: string }>("SELECT name FROM lead_sources ORDER BY name")).map((r) => r.name);
export async function getSetting<T>(key: string, fallback: T): Promise<T> {
  const row = await one<{ value: T }>("SELECT value FROM settings WHERE key = $1", [key]);
  return (row?.value as T) ?? fallback;
}
export const propertyOptions = () => q<{ id: number; title: string; locality: string | null }>("SELECT id, title, locality FROM properties ORDER BY title");
export const projectOptions = () => q<{ id: number; name: string; developer: string | null }>("SELECT id, name, developer FROM projects ORDER BY name");

/** Bell count: unread notifications (new enquiries, assignments; see lib/notify) plus follow-ups due today or overdue. */
export async function notificationCount(userId: number, role: string): Promise<number> {
  const bell = await notificationBell(userId, role);
  return bell.count;
}

/** Bell count and latest id in one round trip: every console layout used to ask for these separately. */
export async function notificationBell(userId: number, role: string): Promise<{ count: number; latestId: number }> {
  const chrome = await consoleChrome(userId, role);
  return { count: chrome.count, latestId: chrome.latestId };
}

/** Layout chrome in one round trip: bell count, latest notification id, and whether old prospects still exist. */
export async function consoleChrome(userId: number, role: string): Promise<{ count: number; latestId: number; olderProspects: number }> {
  const mine = role === "admin" ? "" : `AND assigned_to = ${Number(userId)}`;
  const due = `next_follow_up_at <= (date_trunc('day', now()) + interval '1 day') AND status NOT IN ('Closed won','Closed lost') ${mine}`;
  const older = role === "admin" ? `(SELECT count(*)::int FROM prospects)` : `(SELECT count(*)::int FROM prospects WHERE assigned_to = $1 OR added_by = $1)`;
  const r = await one<{ n: number; latest: number | null; older: number }>(
    `SELECT (SELECT count(*) FROM leads WHERE ${due}) + (SELECT count(*) FROM prospects WHERE ${due}) + (SELECT count(*) FROM notifications WHERE user_id = $1 AND read_at IS NULL) AS n,
            (SELECT max(id) FROM notifications WHERE user_id = $1) AS latest,
            ${older} AS older`,
    [userId],
  );
  return { count: Number(r?.n ?? 0), latestId: Number(r?.latest ?? 0), olderProspects: Number(r?.older ?? 0) };
}

export interface StoredNotification { id: number; kind: string; title: string; body: string | null; href: string | null; created_at: Date; read_at: Date | null }
/** The person's notifications, newest first; with `afterId`, only ones newer than that. */
export const listStoredNotifications = (userId: number, opts: { afterId?: number; limit?: number } = {}) =>
  q<StoredNotification>("SELECT id, kind, title, body, href, created_at, read_at FROM notifications WHERE user_id = $1 AND id > $2 ORDER BY id DESC LIMIT $3", [userId, opts.afterId ?? 0, opts.limit ?? 100]);
export const latestNotificationId = async (userId: number) => Number((await one<{ id: number | null }>("SELECT max(id) AS id FROM notifications WHERE user_id = $1", [userId]))?.id ?? 0);
/** Marks one notification read, or all of them without an id. Returns the link of the one marked. */
export async function markNotificationsRead(userId: number, id?: number): Promise<string | null> {
  if (!id) { await q("UPDATE notifications SET read_at = now() WHERE user_id = $1 AND read_at IS NULL", [userId]); return null; }
  return (await one<{ href: string | null }>("UPDATE notifications SET read_at = COALESCE(read_at, now()) WHERE id = $1 AND user_id = $2 RETURNING href", [id, userId]))?.href ?? null;
}

export interface Notification { kind: string; title: string; detail: string; href: string; at: Date | null }
export async function listNotifications(userId: number, role: string): Promise<Notification[]> {
  const mine = role === "admin" ? "" : `AND l.assigned_to = ${Number(userId)}`;
  const base = role === "admin" ? "/admin" : "/employee";
  const [leads, prospects, fresh] = await Promise.all([
    q<{ id: number; name: string; next_follow_up_at: Date }>(`SELECT l.id, l.name, l.next_follow_up_at FROM leads l WHERE l.next_follow_up_at <= (date_trunc('day', now()) + interval '1 day') AND l.status NOT IN ('Closed won','Closed lost') ${mine} ORDER BY l.next_follow_up_at`),
    q<{ id: number; name: string; next_follow_up_at: Date }>(`SELECT l.id, l.name, l.next_follow_up_at FROM prospects l WHERE l.next_follow_up_at <= (date_trunc('day', now()) + interval '1 day') AND l.status NOT IN ('Closed won','Closed lost') ${mine} ORDER BY l.next_follow_up_at`),
    role === "admin" ? q<{ id: number; name: string; created_at: Date; source: string }>("SELECT id, name, created_at, source FROM leads WHERE assigned_to IS NULL AND status = 'New' ORDER BY created_at DESC") : Promise.resolve([]),
  ]);
  const out: Notification[] = [
    ...leads.map((l) => ({ kind: "Follow-up", title: l.name, detail: "Lead follow-up due", href: `${base}/leads/${l.id}`, at: l.next_follow_up_at })),
    ...prospects.map((l) => ({ kind: "Follow-up", title: l.name, detail: "Prospect follow-up due", href: `${base}/prospects/${l.id}`, at: l.next_follow_up_at })),
  ];
  if (role === "admin") {
    out.push(...fresh.map((l) => ({ kind: "New lead", title: l.name, detail: `Unassigned, from ${l.source}`, href: `/admin/leads/${l.id}`, at: l.created_at })));
  }
  return out;
}

export interface SearchHit { kind: "Lead" | "Prospect" | "Property" | "Project"; id: number; title: string; detail: string; href: string }
export async function globalSearch(term: string, userId: number, role: string): Promise<SearchHit[]> {
  const t = `%${term.trim()}%`;
  if (!term.trim()) return [];
  const mine = role === "admin" ? "" : `AND (assigned_to = ${Number(userId)} OR created_by = ${Number(userId)})`;
  const mineP = role === "admin" ? "" : `AND (assigned_to = ${Number(userId)} OR added_by = ${Number(userId)})`;
  const base = role === "admin" ? "/admin" : "/employee";
  const admin = role === "admin";
  const [leads, prospects, props, projs] = await Promise.all([
    q<{ id: number; name: string; phone: string; status: string }>(`SELECT id, name, phone, status FROM leads WHERE (name ILIKE $1 OR phone ILIKE $1) ${mine} ORDER BY created_at DESC LIMIT 10`, [t]),
    q<{ id: number; name: string; phone: string; status: string }>(`SELECT id, name, phone, status FROM prospects WHERE (name ILIKE $1 OR phone ILIKE $1) ${mineP} ORDER BY created_at DESC LIMIT 10`, [t]),
    admin ? q<{ id: number; title: string; locality: string | null }>("SELECT id, title, locality FROM properties WHERE title ILIKE $1 OR locality ILIKE $1 ORDER BY updated_at DESC LIMIT 10", [t]) : Promise.resolve([]),
    admin ? q<{ id: number; name: string; locality: string | null }>("SELECT id, name, locality FROM projects WHERE name ILIKE $1 OR locality ILIKE $1 LIMIT 10", [t]) : Promise.resolve([]),
  ]);
  const out: SearchHit[] = [
    ...leads.map((l) => ({ kind: "Lead" as const, id: l.id, title: l.name, detail: `${role === "admin" ? l.phone : maskPhone(l.phone)} · ${l.status}`, href: `${base}/leads/${l.id}` })),
    ...prospects.map((l) => ({ kind: "Prospect" as const, id: l.id, title: l.name, detail: `${role === "admin" ? l.phone : maskPhone(l.phone)} · ${l.status}`, href: `${base}/prospects/${l.id}` })),
  ];
  if (admin) {
    out.push(...props.map((p) => ({ kind: "Property" as const, id: p.id, title: p.title, detail: p.locality ?? "", href: `/admin/properties/${p.id}` })));
    out.push(...projs.map((p) => ({ kind: "Project" as const, id: p.id, title: p.name, detail: p.locality ?? "", href: `/admin/projects/${p.id}` })));
  }
  return out;
}
