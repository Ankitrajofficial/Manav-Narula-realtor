import { clientIp, tooMany } from "@/lib/rate-limit";
import { NextResponse } from "next/server";
import { one, q } from "@/lib/db";
import { toE164 } from "@/lib/records";
import { suggestProperties } from "@/lib/site-data";
import { forwardLeads } from "@/lib/lead-webhook";
import { afterWork } from "@/lib/after-work";
import { runAutoAssign } from "@/lib/auto-assign";
import { notifyAdmins } from "@/lib/notify";

const SOURCES = ["home_loan", "popup_consultation", "popup_enquiry", "project_page"];

/**
 * Every enquiry on the website becomes a lead in the shared database (source: Website, or home_loan /
 * popup_consultation for the home loans form and the consultation pop-up),
 * with a "created" activity row. If CRM_WEBHOOK_URL is set the lead is also forwarded as JSON.
 */
export async function POST(req: Request) {
  // Enough for any real visitor; these stop a script filling the lead list, staff batches and the WhatsApp bill.
  if (tooMany(`enquiry:ip:${clientIp(req.headers)}`, 10, 10 * 60_000) || tooMany("enquiry:all", 200, 10 * 60_000)) {
    return NextResponse.json({ ok: false, error: "Too many enquiries just now. Please call or WhatsApp us, or try again in a few minutes." }, { status: 429 });
  }
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid JSON" }, { status: 400 });
  }
  // The hidden field only bots fill in: they get a normal-looking answer and nothing is saved.
  if (body.hp_field) return NextResponse.json({ ok: true });
  // Nothing from the public form is stored longer than this.
  for (const [k, cap] of Object.entries({ name: 120, email: 200, budget: 80, locality: 120, subject: 300, message: 2000, visitDate: 40, page: 300 })) {
    if (typeof body[k] === "string") body[k] = (body[k] as string).slice(0, cap);
    else if (body[k] != null && typeof body[k] !== "number") body[k] = undefined;
  }
  const name = String(body.name ?? "").trim();
  const phone = toE164(String(body.phone ?? ""));
  if (name.length < 2 || !phone) {
    return NextResponse.json({ ok: false, error: "Name and a 10-digit Indian mobile number are required" }, { status: 422 });
  }
  if (tooMany(`enquiry:phone:${phone}`, 3, 10 * 60_000)) return NextResponse.json({ ok: false, error: "We already have this enquiry. An advisor will contact you soon." }, { status: 429 });
  // An ad link (/l/<slug>): the lead takes the link's channel as its source, and its project.
  const link = Number(body.linkId) ? await one<{ id: number; name: string; slug: string; channel: string; project_id: number | null }>("SELECT id, name, slug, channel, project_id FROM lead_links WHERE id = $1 AND active", [Number(body.linkId)]) : null;
  const propertyId = Number(body.propertyId) || null;
  const projectId = Number(body.projectId) || link?.project_id || null;
  const interest = ["Buy", "Sell", "Rent"].includes(String(body.interest)) ? String(body.interest) : propertyId || projectId ? "Buy" : null;
  const source = link ? link.channel : SOURCES.includes(String(body.source)) ? String(body.source) : "Website";
  // Extra labelled answers (loan amount, employment type...) are kept on the lead as note lines.
  const extra = body.details && typeof body.details === "object" ? Object.entries(body.details as Record<string, unknown>).filter(([k, v]) => k.length <= 40 && v != null && String(v).trim()).slice(0, 10).map(([k, v]) => `${k}: ${String(v).trim().slice(0, 200)}`) : [];
  const parts = [body.subject && `Regarding: ${body.subject}`, ...extra, body.visitDate && `Preferred visit date: ${body.visitDate}`, body.message && String(body.message).trim()].filter(Boolean);
  const notes = parts.join("\n") || null;
  const locality = body.locality ? String(body.locality) : propertyId ? (await one<{ locality: string }>("SELECT locality FROM properties WHERE id = $1", [propertyId]))?.locality ?? null : null;

  try {
    const lead = await one<{ id: number }>(
      "INSERT INTO leads (name, phone, email, interest, budget, locality, property_id, project_id, source, status, notes, whatsapp_opt_in, link_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'New',$10,true,$11) RETURNING id",
      [name, phone, body.email ? String(body.email) : null, interest, body.budget ? String(body.budget) : null, locality, propertyId, projectId, source, notes, link?.id ?? null],
    );
    const how = link ? `${link.channel} ad link "${link.name}"` : source === "home_loan" ? "Home loan enquiry" : source === "popup_consultation" ? "Free consultation pop-up" : source === "popup_enquiry" ? `Enquiry pop-up: ${String(body.subject ?? "")}` : source === "project_page" ? `Enquiry from the ${String(body.subject ?? "project")} page` : "Enquiry from website";
    await q("INSERT INTO lead_activities (lead_id, type, body, to_status) VALUES ($1, 'created', $2, 'New')", [lead!.id, `${how}${link ? ` (/l/${link.slug})` : body.page ? ` (${body.page})` : ""}`]);
    console.log("[lead]", lead!.id, name, phone);
    await notifyAdmins({ kind: "new_lead", title: `New enquiry: ${name}`, body: `${phone} · ${how}`, path: `leads/${lead!.id}` });
    void forwardLeads([lead!.id]);
    afterWork("auto-assign", () => runAutoAssign());
    const suggestions = source === "popup_consultation" ? await suggestProperties({ interest, budget: body.budget ? String(body.budget) : null, locality }).catch(() => []) : undefined;
    return NextResponse.json({ ok: true, id: lead!.id, suggestions });
  } catch (err) {
    console.error("[lead] insert failed", err);
    return NextResponse.json({ ok: false, error: "Could not save the enquiry" }, { status: 500 });
  }
}
