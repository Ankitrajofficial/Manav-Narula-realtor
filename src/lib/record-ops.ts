import "server-only";
import { one } from "@/lib/db";
import type { SessionUser } from "@/lib/auth";
import { LEAD_STATUSES } from "@/lib/console";
import { afterWork } from "@/lib/after-work";
import { runAutoAssign } from "@/lib/auto-assign";

type Kind = "lead" | "prospect";
const table = (k: Kind) => (k === "lead" ? "leads" : "prospects");
const idCol = (k: Kind) => (k === "lead" ? "lead_id" : "prospect_id");
const ownerCol = (k: Kind) => (k === "lead" ? "created_by" : "added_by");

export interface RecordOpResult {
  ok: boolean;
  error?: string;
  toast?: string;
  status?: string;
  next_follow_up_at?: string | null;
  activity?: { id: number; type: string; body: string | null; from_status: string | null; to_status: string | null; scheduled_at: string | null; created_at: string; user_name: string | null };
}

const access = (kind: Kind, user: SessionUser, idParam: string, userParam: string) =>
  user.role === "admin" ? `id = ${idParam}` : `id = ${idParam} AND (assigned_to = ${userParam} OR ${ownerCol(kind)} = ${userParam})`;

const stamp = (kind: Kind) => (kind === "prospect" ? ", last_contacted_at = now()" : ", last_activity_at = now()");

/** Status change in one round trip. Auto-assign runs after the response so the employee is not blocked. */
export async function applyStatus(kind: Kind, id: number, status: string, user: SessionUser): Promise<RecordOpResult> {
  if (!(LEAD_STATUSES as readonly string[]).includes(status)) return { ok: false, error: "Unknown status" };
  const row = await one<{ id: number; name: string; from_status: string; activity_id: number | null; created_at: Date | null }>(
    `WITH prev AS (
       SELECT id, status, name FROM ${table(kind)} WHERE ${access(kind, user, "$2", "$3")}
     ),
     upd AS (
       UPDATE ${table(kind)} t SET status = $1, updated_at = now()${stamp(kind)}
       FROM prev WHERE t.id = prev.id AND prev.status IS DISTINCT FROM $1
       RETURNING t.id, prev.status AS from_status, prev.name
     ),
     ins AS (
       INSERT INTO lead_activities (${idCol(kind)}, user_id, type, body, from_status, to_status)
       SELECT id, $3, 'status', 'Status changed to ' || $1, from_status, $1 FROM upd
       RETURNING id, created_at
     )
     SELECT prev.id, prev.name, prev.status AS from_status, ins.id AS activity_id, ins.created_at
     FROM prev LEFT JOIN ins ON true`,
    [status, id, user.id],
  );
  if (!row) return { ok: false, error: "Record not found" };
  if (kind === "lead" && row.from_status === "New" && row.activity_id) afterWork("auto-assign", () => runAutoAssign());
  return {
    ok: true,
    toast: `Status set to ${status}`,
    status,
    activity: row.activity_id ? { id: row.activity_id, type: "status", body: `Status changed to ${status}`, from_status: row.from_status, to_status: status, scheduled_at: null, created_at: new Date(row.created_at ?? Date.now()).toISOString(), user_name: user.name } : undefined,
  };
}

export async function applyNote(kind: Kind, id: number, body: string, user: SessionUser): Promise<RecordOpResult> {
  if (!body) return { ok: false, error: "Write a note first" };
  const touch = kind === "prospect"
    ? "UPDATE prospects SET last_contacted_at = now(), updated_at = now() WHERE id = (SELECT id FROM ok)"
    : "UPDATE leads SET last_activity_at = now(), updated_at = now() WHERE id = (SELECT id FROM ok)";
  const row = await one<{ id: number; created_at: Date }>(
    `WITH ok AS (
       SELECT id FROM ${table(kind)} WHERE ${access(kind, user, "$1", "$2")}
     ),
     ins AS (
       INSERT INTO lead_activities (${idCol(kind)}, user_id, type, body)
       SELECT $1, $2, 'note', $3 FROM ok
       RETURNING id, created_at
     ),
     upd AS (${touch} RETURNING id)
     SELECT ins.id, ins.created_at FROM ins`,
    [id, user.id, body],
  );
  if (!row) return { ok: false, error: "Record not found" };
  return { ok: true, toast: "Note added", activity: { id: row.id, type: "note", body, from_status: null, to_status: null, scheduled_at: null, created_at: new Date(row.created_at).toISOString(), user_name: user.name } };
}

export async function applyCall(kind: Kind, id: number, channel: "call" | "whatsapp", user: SessionUser): Promise<RecordOpResult> {
  const body = channel === "call" ? "Called" : "Messaged on WhatsApp";
  const touch = kind === "prospect"
    ? "UPDATE prospects SET last_contacted_at = now(), updated_at = now() WHERE id = (SELECT id FROM ok)"
    : "UPDATE leads SET last_activity_at = now(), updated_at = now() WHERE id = (SELECT id FROM ok)";
  const row = await one<{ id: number; created_at: Date }>(
    `WITH ok AS (
       SELECT id FROM ${table(kind)} WHERE ${access(kind, user, "$1", "$2")}
     ),
     ins AS (
       INSERT INTO lead_activities (${idCol(kind)}, user_id, type, body)
       SELECT $1, $2, $3, $4 FROM ok
       RETURNING id, created_at
     ),
     upd AS (${touch} RETURNING id)
     SELECT ins.id, ins.created_at FROM ins`,
    [id, user.id, channel, body],
  );
  if (!row) return { ok: false, error: "Record not found" };
  return { ok: true, toast: channel === "call" ? "Call logged" : "WhatsApp logged", activity: { id: row.id, type: channel, body, from_status: null, to_status: null, scheduled_at: null, created_at: new Date(row.created_at).toISOString(), user_name: user.name } };
}

export async function applyFollowUp(kind: Kind, id: number, date: string, time: string, user: SessionUser): Promise<RecordOpResult> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { ok: false, error: "Pick a follow-up date" };
  const at = new Date(`${date}T${time}:00+05:30`);
  const row = await one<{ id: number; from_status: string; status: string; next_follow_up_at: Date; activity_id: number; created_at: Date }>(
    `WITH prev AS (
       SELECT id, status FROM ${table(kind)} WHERE ${access(kind, user, "$1", "$2")}
     ),
     upd AS (
       UPDATE ${table(kind)} t SET next_follow_up_at = $3, updated_at = now()${stamp(kind)},
         status = CASE WHEN prev.status = 'New' THEN 'Follow up' ELSE t.status END
       FROM prev WHERE t.id = prev.id
       RETURNING t.id, prev.status AS from_status, t.status, t.next_follow_up_at
     ),
     st AS (
       INSERT INTO lead_activities (${idCol(kind)}, user_id, type, body, from_status, to_status)
       SELECT id, $2, 'status', 'Status changed to Follow up', from_status, 'Follow up' FROM upd WHERE from_status = 'New'
       RETURNING id
     ),
     ins AS (
       INSERT INTO lead_activities (${idCol(kind)}, user_id, type, body, scheduled_at)
       SELECT id, $2, 'follow_up', 'Follow-up scheduled', $3 FROM upd
       RETURNING id, created_at
     )
     SELECT upd.id, upd.from_status, upd.status, upd.next_follow_up_at, ins.id AS activity_id, ins.created_at
     FROM upd JOIN ins ON true LEFT JOIN st ON true`,
    [id, user.id, at.toISOString()],
  );
  if (!row) return { ok: false, error: "Record not found" };
  if (kind === "lead" && row.from_status === "New") afterWork("auto-assign", () => runAutoAssign());
  return {
    ok: true,
    toast: "Follow-up scheduled",
    status: row.status,
    next_follow_up_at: new Date(row.next_follow_up_at).toISOString(),
    activity: { id: row.activity_id, type: "follow_up", body: "Follow-up scheduled", from_status: null, to_status: null, scheduled_at: at.toISOString(), created_at: new Date(row.created_at).toISOString(), user_name: user.name },
  };
}
