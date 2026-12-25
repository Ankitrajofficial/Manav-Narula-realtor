import "server-only";
import { one, q } from "@/lib/db";

const OPEN = "status NOT IN ('Closed won','Closed lost')";

export async function adminStats() {
  const { stats } = await adminDashboardCounts();
  return stats;
}

/** What is waiting on the admin: each of these stays stuck until someone acts. */
export async function adminAttention() {
  const { attention } = await adminDashboardCounts();
  return attention;
}

/** One round trip for every dashboard tile and attention count. */
export async function adminDashboardCounts() {
  const row = await one<{
    leads_today: number; leads_week: number; hot: number; follow_ups_today: number; site_visits_week: number; sales_month: string | number;
    unassigned: number; overdue: number; sales_to_approve: number;
  }>(`SELECT
      (SELECT count(*)::int FROM leads WHERE created_at >= date_trunc('day', now())) AS leads_today,
      (SELECT count(*)::int FROM leads WHERE created_at >= date_trunc('week', now())) AS leads_week,
      (SELECT count(*)::int FROM leads WHERE status = 'Hot lead') AS hot,
      (SELECT count(*)::int FROM leads WHERE ${OPEN} AND next_follow_up_at >= date_trunc('day', now()) AND next_follow_up_at < date_trunc('day', now()) + interval '1 day') AS follow_ups_today,
      (SELECT count(DISTINCT lead_id)::int FROM lead_activities WHERE to_status = 'Site visit' AND created_at >= date_trunc('week', now())) AS site_visits_week,
      (SELECT coalesce(sum(deal_value),0)::bigint FROM sales WHERE status = 'Approved' AND sale_date >= date_trunc('month', now())::date) AS sales_month,
      (SELECT count(*)::int FROM leads WHERE assigned_to IS NULL AND ${OPEN}) AS unassigned,
      ((SELECT count(*) FROM leads WHERE ${OPEN} AND next_follow_up_at < now()) + (SELECT count(*) FROM prospects WHERE ${OPEN} AND next_follow_up_at < now()))::int AS overdue,
      (SELECT count(*)::int FROM sales WHERE status = 'Pending approval') AS sales_to_approve`);
  return {
    stats: {
      leadsToday: Number(row?.leads_today ?? 0),
      leadsWeek: Number(row?.leads_week ?? 0),
      hot: Number(row?.hot ?? 0),
      followUpsToday: Number(row?.follow_ups_today ?? 0),
      siteVisitsWeek: Number(row?.site_visits_week ?? 0),
      salesMonth: Number(row?.sales_month ?? 0),
    },
    attention: { unassigned: Number(row?.unassigned ?? 0), overdue: Number(row?.overdue ?? 0), salesToApprove: Number(row?.sales_to_approve ?? 0) },
  };
}

export async function leadsPerDay(days = 30) {
  const rows = await q<{ d: string; n: number }>(`SELECT to_char(created_at::date, 'YYYY-MM-DD') AS d, count(*)::int AS n FROM leads WHERE created_at >= date_trunc('day', now()) - ($1::int - 1) * interval '1 day' GROUP BY 1`, [days]);
  const map = new Map(rows.map((r) => [r.d, Number(r.n)]));
  const out: { x: string; y: number }[] = [];
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - i);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    out.push({ x: d.toLocaleDateString("en-IN", { day: "numeric", month: "short" }), y: map.get(key) ?? 0 });
  }
  return out;
}

export async function leadsBySource() {
  const rows = await q<{ source: string; n: number }>("SELECT source, count(*)::int AS n FROM leads GROUP BY source ORDER BY n DESC");
  return rows.map((r) => ({ label: r.source, value: Number(r.n) }));
}

export function latestLeads(limit = 10) {
  return q<{ id: number; name: string; phone: string; source: string; status: string; assigned_name: string | null; created_at: Date }>("SELECT l.id, l.name, l.phone, l.source, l.status, u.name AS assigned_name, l.created_at FROM leads l LEFT JOIN users u ON u.id = l.assigned_to ORDER BY l.created_at DESC LIMIT $1", [limit]);
}

export function employeeWorkload() {
  return q<{ id: number; name: string; open_leads: number; open_prospects: number }>(`SELECT u.id, u.name,
    (SELECT count(*)::int FROM leads l WHERE l.assigned_to = u.id AND l.${OPEN}) AS open_leads,
    (SELECT count(*)::int FROM prospects p WHERE p.assigned_to = u.id AND p.${OPEN}) AS open_prospects
    FROM users u WHERE u.status = 'active' AND u.role = 'employee' ORDER BY open_leads DESC, open_prospects DESC, u.name`);
}

export interface FollowUpRow { kind: "lead" | "prospect"; id: number; name: string; phone: string; status: string; next_follow_up_at: Date; assigned_name: string | null }
export function overdueFollowUps(userId?: number, limit = 10) {
  const mine = userId ? `AND x.assigned_to = ${Number(userId)}` : "";
  return q<FollowUpRow>(`SELECT * FROM (
    SELECT 'lead' AS kind, l.id, l.name, l.phone, l.status, l.next_follow_up_at, u.name AS assigned_name, l.assigned_to FROM leads l LEFT JOIN users u ON u.id = l.assigned_to WHERE l.${OPEN} AND l.next_follow_up_at < now()
    UNION ALL
    SELECT 'prospect', p.id, p.name, p.phone, p.status, p.next_follow_up_at, u.name, p.assigned_to FROM prospects p LEFT JOIN users u ON u.id = p.assigned_to WHERE p.${OPEN} AND p.next_follow_up_at < now()
  ) x WHERE true ${mine} ORDER BY x.next_follow_up_at LIMIT ${Number(limit)}`);
}

export function todaysFollowUps(userId: number) {
  return q<FollowUpRow>(`SELECT * FROM (
    SELECT 'lead' AS kind, l.id, l.name, l.phone, l.status, l.next_follow_up_at, NULL::text AS assigned_name, l.assigned_to FROM leads l WHERE l.${OPEN} AND l.next_follow_up_at < date_trunc('day', now()) + interval '1 day'
    UNION ALL
    SELECT 'prospect', p.id, p.name, p.phone, p.status, p.next_follow_up_at, NULL::text, p.assigned_to FROM prospects p WHERE p.${OPEN} AND p.next_follow_up_at < date_trunc('day', now()) + interval '1 day'
  ) x WHERE x.assigned_to = $1 ORDER BY x.next_follow_up_at`, [userId]);
}

export async function employeeStats(userId: number) {
  const row = await one<{ assigned: number; follow_ups_today: number; hot: number; sales_month: string | number }>(
    `SELECT
      (SELECT count(*)::int FROM leads WHERE assigned_to = $1 AND ${OPEN}) AS assigned,
      ((SELECT count(*) FROM leads WHERE assigned_to = $1 AND ${OPEN} AND next_follow_up_at < date_trunc('day', now()) + interval '1 day')
        + (SELECT count(*) FROM prospects WHERE assigned_to = $1 AND ${OPEN} AND next_follow_up_at < date_trunc('day', now()) + interval '1 day'))::int AS follow_ups_today,
      ((SELECT count(*) FROM leads WHERE assigned_to = $1 AND status = 'Hot lead')
        + (SELECT count(*) FROM prospects WHERE assigned_to = $1 AND status = 'Hot lead'))::int AS hot,
      (SELECT coalesce(sum(deal_value),0)::bigint FROM sales WHERE employee_id = $1 AND sale_date >= date_trunc('month', now())::date) AS sales_month`,
    [userId],
  );
  return { assigned: Number(row?.assigned ?? 0), followUpsToday: Number(row?.follow_ups_today ?? 0), hot: Number(row?.hot ?? 0), salesMonth: Number(row?.sales_month ?? 0) };
}

export function tasksDueThisWeek(userId: number) {
  return q<{ id: number; title: string; due_date: Date | null; priority: string; status: string }>("SELECT id, title, due_date, priority, status FROM tasks WHERE assigned_to = $1 AND status <> 'Done' AND (due_date IS NULL OR due_date < (date_trunc('week', now()) + interval '7 days')::date) ORDER BY due_date NULLS LAST, priority", [userId]);
}

