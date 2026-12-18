import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { logActivity } from "@/lib/activity";
import { emitEvent } from "@/lib/events";
import { contactLabel } from "@/lib/utils";
import { nextFollowUpAt } from "@/lib/warm-cadence";
import type { GEvent } from "@/lib/integrations/google";

export { nextFollowUpAt, shouldWarm } from "@/lib/warm-cadence";

type Db = ReturnType<typeof createAdminClient>;
type Stage = { id: string; key: string; position: number; is_won: boolean; is_lost: boolean };

let stageCache: { at: number; stages: Stage[] } | null = null;
export async function stages(db: Db = createAdminClient()) {
  if (stageCache && Date.now() - stageCache.at < 60_000) return stageCache.stages;
  const { data, error } = await db.from("pipeline_stages").select("id, key, position, is_won, is_lost").order("position");
  if (error) throw new Error(error.message);
  stageCache = { at: Date.now(), stages: (data ?? []) as Stage[] };
  return stageCache.stages;
}
/** The Warm sections: new warm leads, ones to follow up later, and older ones. You move people between them. */
export const WARM_KEYS = ["warm", "warm_later", "warm_old"] as const;
export async function warmStageIds(db?: Db) {
  return (await stages(db)).filter((s) => (WARM_KEYS as readonly string[]).includes(s.key)).map((s) => s.id);
}
export async function stageId(key: string, db?: Db) {
  const s = (await stages(db)).find((x) => x.key === key);
  if (!s) throw new Error(`Pipeline stage "${key}" is missing`);
  return s.id;
}

/**
 * Put a contact in the Warm stage of the pipeline, with a follow-up reminder. Idempotent:
 * - an open deal before Warm moves to Warm; at Warm or later it's left alone (e.g. already Booked);
 * - otherwise a Warm deal is created;
 * - the contact's open tasks (e.g. a dialer callback) are linked to the deal, and if there are none
 *   a "Follow up" task is created for the next business day.
 */
export async function ensureWarm(contactId: string, opts: { userId: string | null; reason: string; note?: string | null }) {
  const db = createAdminClient();
  const all = await stages(db);
  const warm = all.find((s) => s.key === "warm");
  if (!warm) throw new Error("Pipeline stage \"warm\" is missing");

  const { data: c } = await db.from("contacts").select("id, first_name, last_name, email, phone, company:companies(name)").eq("id", contactId).maybeSingle();
  if (!c) throw new Error("Contact not found");
  const person = contactLabel(c) || "Lead";
  const company = (c.company as unknown as { name: string } | null)?.name ?? null;

  const { data: deals } = await db.from("deals").select("id, stage_id").eq("contact_id", contactId).order("created_at", { ascending: false });
  const open = (deals ?? []).find((d) => { const s = all.find((x) => x.id === d.stage_id); return s && !s.is_won && !s.is_lost; });

  let dealId: string;
  let added = false;
  if (open) {
    dealId = open.id;
    const cur = all.find((s) => s.id === open.stage_id)!;
    if (cur.position < warm.position) {
      await db.from("deals").update({ stage_id: warm.id, warm_at: new Date().toISOString() }).eq("id", open.id);
      await emitEvent({ type: "stage_changed", contactId, dealId: open.id, data: { stage_key: "warm" } });
      added = true;
    } else if (cur.position > warm.position) {
      // Already Booked or further along: no follow-up reminders needed.
      return { dealId, added: false };
    }
  } else {
    const { data: created, error } = await db.from("deals").insert({
      name: company ? `${company} — ${person}` : person, contact_id: contactId, stage_id: warm.id,
      owner_id: opts.userId, source: "cold_call", warm_at: new Date().toISOString(),
    }).select("id").single();
    if (error) throw new Error(error.message);
    dealId = created.id;
    added = true;
    await emitEvent({ type: "stage_changed", contactId, dealId, data: { stage_key: "warm" } });
    await db.from("contacts").update({ status: "prospect" }).eq("id", contactId).eq("status", "lead");
  }

  // Reminders: reuse open tasks (dialer callbacks), else schedule the first follow-up.
  await db.from("tasks").update({ deal_id: dealId }).eq("contact_id", contactId).is("completed_at", null).is("deal_id", null);
  const { count } = await db.from("tasks").select("id", { count: "exact", head: true }).eq("contact_id", contactId).is("completed_at", null);
  if (!count) {
    await db.from("tasks").insert({
      title: `Follow up with ${person}`, description: opts.note || null, due_at: nextFollowUpAt(0).toISOString(), priority: "high",
      assignee_id: opts.userId, created_by: opts.userId, contact_id: contactId, deal_id: dealId,
    });
  }
  if (added) {
    await logActivity({ type: "stage_change", contact_id: contactId, deal_id: dealId, actor_id: opts.userId, title: `Added to Warm (${opts.reason})`, body: opts.note || null, metadata: { warm: "added", reason: opts.reason } });
  }
  return { dealId, added };
}

/**
 * A meeting got booked with this contact: their open deal moves to Booked (or one is created there), the
 * appointment time is saved, open reminders are completed, and it counts toward "Meetings booked".
 */
export async function markBooked(contactId: string, opts: {
  userId: string | null; dealId?: string | null; appointmentAt: string; title: string; via: "crm" | "google_calendar"; eventId?: string | null;
}) {
  const db = createAdminClient();
  const all = await stages(db);
  const booked = all.find((s) => s.key === "booked");
  if (!booked) throw new Error("Pipeline stage \"booked\" is missing");

  const { data: deals } = await db.from("deals").select("id, stage_id").eq("contact_id", contactId).order("created_at", { ascending: false });
  const isOpen = (d: { stage_id: string }) => { const s = all.find((x) => x.id === d.stage_id); return !!s && !s.is_won && !s.is_lost; };
  const open = (deals ?? []).find((d) => d.id === opts.dealId && isOpen(d)) ?? (deals ?? []).find(isOpen);

  let dealId: string;
  if (open) {
    dealId = open.id;
    const cur = all.find((s) => s.id === open.stage_id)!;
    if (cur.position < booked.position) {
      await db.from("deals").update({ stage_id: booked.id, appointment_at: opts.appointmentAt }).eq("id", open.id);
      await emitEvent({ type: "stage_changed", contactId, dealId, data: { stage_key: "booked" } });
    } else {
      await db.from("deals").update({ appointment_at: opts.appointmentAt }).eq("id", open.id);
    }
  } else {
    const { data: c } = await db.from("contacts").select("first_name, last_name, email, phone, company:companies(name)").eq("id", contactId).maybeSingle();
    const person = (c && contactLabel(c)) || "Lead";
    const company = (c?.company as unknown as { name: string } | null)?.name ?? null;
    const { data: created, error } = await db.from("deals").insert({
      name: company ? `${company} — ${person}` : person, contact_id: contactId, stage_id: booked.id,
      owner_id: opts.userId, source: "cold_call", appointment_at: opts.appointmentAt,
    }).select("id").single();
    if (error) throw new Error(error.message);
    dealId = created.id;
    await emitEvent({ type: "stage_changed", contactId, dealId, data: { stage_key: "booked" } });
  }
  await db.from("contacts").update({ status: "prospect" }).eq("id", contactId).eq("status", "lead");
  await db.from("tasks").update({ completed_at: new Date().toISOString() }).eq("contact_id", contactId).is("completed_at", null);
  const when = new Date(opts.appointmentAt).toLocaleString("en-CA", { timeZone: "America/Toronto", weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  await logActivity({
    type: "meeting", contact_id: contactId, deal_id: dealId, actor_id: opts.userId,
    title: `Meeting booked: ${opts.title}`, body: `${when}${opts.via === "google_calendar" ? " · found in Google Calendar" : ""}`,
    metadata: { warm: "booked", via: opts.via, event_id: opts.eventId ?? null },
  });
  return { dealId };
}

const norm = (s: string) => ` ${s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9@.]+/g, " ").trim()} `;
const GENERIC = new Set(["inc", "ltd", "llc", "corp", "company", "services", "service", "landscaping", "construction", "plumbing", "roofing", "the"]);

/**
 * Events Carson books straight in Google Calendar: if a new upcoming event invites exactly one Warm lead (by
 * email), or its title names exactly one Warm lead (full name or business name), that lead moves to Booked.
 * Ambiguous or no matches are left alone.
 */
export async function detectWarmBookings(calendarId: string, ownerId: string | null, events: GEvent[]) {
  const now = Date.now();
  const fresh = events.filter((g) => {
    const start = g.start?.dateTime ? Date.parse(g.start.dateTime) : NaN;
    const created = g.created ? Date.parse(g.created) : NaN;
    return start > now && created > now - 3 * 86400_000;
  });
  if (!fresh.length) return 0;

  const db = createAdminClient();
  const warm = await warmStageIds(db);
  const { data: deals } = await db.from("deals")
    .select("id, contact:contacts(id, first_name, last_name, email, company:companies(name))").in("stage_id", warm).limit(2000);
  type C = { id: string; first_name: string | null; last_name: string | null; email: string | null; company: { name: string } | null };
  const leads = (deals ?? []).map((d) => ({ dealId: d.id as string, c: d.contact as unknown as C | null })).filter((x) => x.c) as { dealId: string; c: C }[];
  if (!leads.length) return 0;

  const { data: already } = await db.from("calendar_events").select("external_id, contact_id")
    .eq("calendar_id", calendarId).eq("external_source", "google").in("external_id", fresh.map((g) => g.id));
  const linked = new Set((already ?? []).filter((r) => r.contact_id).map((r) => r.external_id));

  let n = 0;
  const done = new Set<string>();
  for (const g of fresh) {
    if (linked.has(g.id)) continue;
    const emails = new Set((g.attendees ?? []).filter((a) => !a.self).map((a) => a.email?.toLowerCase()).filter(Boolean));
    let hits = leads.filter((l) => l.c.email && emails.has(l.c.email.toLowerCase()));
    if (!hits.length) {
      const title = norm(g.summary ?? "");
      hits = leads.filter(({ c }) => {
        const full = norm(`${c.first_name ?? ""} ${c.last_name ?? ""}`).trim();
        const company = c.company?.name ? norm(c.company.name).trim() : "";
        const nameHit = !!c.first_name && !!c.last_name && full.length >= 5 && title.includes(` ${full} `);
        const companyHit = company.length >= 4 && !GENERIC.has(company) && title.includes(` ${company} `);
        return nameHit || companyHit;
      });
    }
    const contacts = new Set(hits.map((h) => h.c.id));
    if (contacts.size !== 1) continue;
    const hit = hits[0];
    if (done.has(hit.c.id)) continue;
    done.add(hit.c.id);
    const { data: row } = await db.from("calendar_events").update({ contact_id: hit.c.id, deal_id: hit.dealId })
      .eq("calendar_id", calendarId).eq("external_source", "google").eq("external_id", g.id).is("contact_id", null).select("id").maybeSingle();
    await markBooked(hit.c.id, { userId: ownerId, dealId: hit.dealId, appointmentAt: new Date(g.start.dateTime!).toISOString(), title: g.summary || "Meeting", via: "google_calendar", eventId: row?.id ?? null });
    n++;
  }
  return n;
}
