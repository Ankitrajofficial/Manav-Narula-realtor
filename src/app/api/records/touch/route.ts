import { NextResponse } from "next/server";
import { getSession, needsNewPin } from "@/lib/auth";
import { applyCall, applyFollowUp, applyNote, applyStatus } from "@/lib/record-ops";

const noStore = { headers: { "Cache-Control": "private, no-store" } };

/** Employee lead/prospect actions: one write, no full page reload. */
export async function POST(req: Request) {
  const user = await getSession();
  if (!user || needsNewPin(user)) return NextResponse.json({ ok: false, error: "Sign in again" }, { status: 401, ...noStore });
  const body = (await req.json().catch(() => ({}))) as Record<string, string>;
  const kind = body.kind === "prospect" ? "prospect" : "lead";
  const id = Number(body.id);
  if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ ok: false, error: "Record not found" }, { status: 400, ...noStore });
  const op = body.op;
  const result = op === "status" ? await applyStatus(kind, id, String(body.status ?? ""), user)
    : op === "note" ? await applyNote(kind, id, String(body.body ?? "").trim(), user)
    : op === "call" ? await applyCall(kind, id, body.channel === "whatsapp" ? "whatsapp" : "call", user)
    : op === "follow_up" ? await applyFollowUp(kind, id, String(body.date ?? ""), /^([01]\d|2[0-3]):[0-5]\d$/.test(String(body.time ?? "")) ? String(body.time) : "10:00", user)
    : { ok: false, error: "Unknown action" };
  return NextResponse.json(result, { status: result.ok ? 200 : 400, ...noStore });
}
