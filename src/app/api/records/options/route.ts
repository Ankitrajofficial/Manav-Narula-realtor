import { NextResponse, type NextRequest } from "next/server";
import { getSession, needsNewPin } from "@/lib/auth";
import { maskPhone } from "@/lib/format";
import { searchLeadOptions, searchLeadPicker, searchProspectOptions, searchProspectPicker } from "@/lib/queries/tasks";

const noStore = { headers: { "Cache-Control": "private, no-store" } };

/** Type-ahead for the sale form and the task call sheet. Employees only see their own records, with phones masked. */
export async function GET(req: NextRequest) {
  const user = await getSession();
  if (!user || needsNewPin(user)) return NextResponse.json({ ok: false }, { status: 401, ...noStore });
  const kind = req.nextUrl.searchParams.get("kind") === "prospect" ? "prospect" : "lead";
  const picker = req.nextUrl.searchParams.get("picker") === "1";
  const term = (req.nextUrl.searchParams.get("q") ?? "").trim().slice(0, 80);
  if (term.length < 1) return NextResponse.json({ ok: true, rows: [] }, noStore);
  const mine = user.role === "admin" ? undefined : user.id;
  if (picker) {
    if (user.role !== "admin") return NextResponse.json({ ok: false }, { status: 403, ...noStore });
    const rows = kind === "lead" ? await searchLeadPicker(term) : await searchProspectPicker(term);
    return NextResponse.json({ ok: true, rows }, noStore);
  }
  const rows = kind === "lead" ? await searchLeadOptions(term, mine) : await searchProspectOptions(term, mine);
  const out = user.role === "admin" ? rows : rows.map((r) => ({ ...r, phone: maskPhone(r.phone) }));
  return NextResponse.json({ ok: true, rows: out }, noStore);
}
