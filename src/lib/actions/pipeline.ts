"use server";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { safe } from "@/lib/actions/util";
import { createContact, createDeal, moveDealStage } from "@/lib/actions/crm";
import { sendTemplateAction } from "@/lib/actions/dialer";
import { ensureWarm, stageId } from "@/lib/warm";
import { endOfTodayToronto, torontoMidnight, torontoWeekStart } from "@/lib/warm-cadence";
import { logActivity } from "@/lib/activity";
import { contactLabel, toE164 } from "@/lib/utils";
import { getProfile } from "@/lib/auth";

async function me() {
  const p = await getProfile();
  if (!p) throw new Error("Not signed in");
  return p;
}

export interface PipelineAddInput {
  contact_id?: string | null;
  first_name?: string; last_name?: string; phone?: string; email?: string;
  business?: string; appointment_at?: string | null; notes?: string; stage_id: string;
}

/** Puts a person in the pipeline. Reuses their existing contact (picked, or matched by phone/email) so cold-call leads aren't duplicated. */
export async function addToPipeline(input: PipelineAddInput) {
  return safe(async () => {
    await me();
    const sb = await createClient();
    let contactId = input.contact_id ?? null;
    const phone = input.phone?.trim() ? toE164(input.phone) : null;
    const email = input.email?.trim().toLowerCase() || null;
    if (!contactId && (phone || email)) {
      const { data } = await sb.from("contacts").select("id").or([phone && `phone.eq.${phone}`, email && `email.eq."${email.replace(/"/g, "")}"`].filter(Boolean).join(",")).limit(1);
      contactId = data?.[0]?.id ?? null;
    }
    if (!contactId) {
      const r = await createContact({ first_name: input.first_name, last_name: input.last_name, phone, email, source: "pipeline" });
      if (!r.ok) throw new Error(r.error);
      contactId = r.data.id;
    }
    const { data: c } = await sb.from("contacts").select("first_name, last_name, email, phone").eq("id", contactId).single();
    const person = contactLabel(c) || "New person";
    const name = input.business?.trim() ? `${input.business.trim()} — ${person}` : person;
    const r = await createDeal({
      name, contact_id: contactId, stage_id: input.stage_id, source: "pipeline",
      notes: input.notes?.trim() || null, appointment_at: input.appointment_at || null,
    });
    if (!r.ok) throw new Error(r.error);
    revalidatePath("/pipeline");
    return r.data;
  });
}

export async function updatePipelineCard(id: string, patch: { appointment_at?: string | null; notes?: string | null }) {
  return safe(async () => {
    await me();
    const sb = await createClient();
    const { error } = await sb.from("deals").update(patch).eq("id", id);
    if (error) throw new Error(error.message);
    revalidatePath("/pipeline");
    revalidatePath(`/deals/${id}`);
    return null;
  });
}

// ───────────── Warm stage & follow-ups ─────────────

const revalidateWarm = () => { revalidatePath("/pipeline"); revalidatePath("/pipeline/follow-ups"); };

/** "Add to Warm" button (dialer, contact page). */
export async function addToWarmAction(contactId: string, note?: string | null) {
  return safe(async () => {
    const p = await me();
    const sb = await createClient();
    const { data: c } = await sb.from("contacts").select("id").eq("id", contactId).maybeSingle();
    if (!c) throw new Error("Contact not found");
    const r = await ensureWarm(contactId, { userId: p.id, reason: "added manually", note: note?.trim() || null });
    revalidateWarm();
    return r;
  });
}

type Channel = "call" | "text" | "email" | "other";
const ACT_TYPE = { call: "call", text: "sms", email: "email", other: "note" } as const;
const CHANNEL_LABEL = { call: "Called", text: "Texted", email: "Emailed", other: "Followed up" } as const;

/** Complete the contact's earliest open task (the current reminder). */
async function completeCurrentTask(contactId: string) {
  const sb = await createClient();
  const { data } = await sb.from("tasks").select("id").eq("contact_id", contactId).is("completed_at", null).order("due_at", { ascending: true, nullsFirst: false }).limit(1);
  if (data?.[0]) await sb.from("tasks").update({ completed_at: new Date().toISOString() }).eq("id", data[0].id);
}

async function warmDeal(dealId: string) {
  const sb = await createClient();
  const { data: d } = await sb.from("deals").select("id, name, contact_id, follow_up_count, contact:contacts(first_name, last_name, email, phone)").eq("id", dealId).maybeSingle();
  if (!d || !d.contact_id) throw new Error("Deal not found");
  return d as unknown as { id: string; name: string; contact_id: string; follow_up_count: number; contact: { first_name: string | null; last_name: string | null; email: string | null; phone: string | null } | null };
}

/** Log a follow-up touch and schedule the next one (nextAt null = no next reminder). */
export async function logFollowUpAction(dealId: string, input: { channel: Channel; note?: string | null; nextAt: string | null }) {
  return safe(async () => {
    const p = await me();
    const d = await warmDeal(dealId);
    const sb = await createClient();
    if (input.nextAt && isNaN(new Date(input.nextAt).getTime())) throw new Error("Pick a valid date for the next follow-up");
    await completeCurrentTask(d.contact_id);
    const n = d.follow_up_count + 1;
    const { error } = await sb.from("deals").update({ follow_up_count: n, last_touch_at: new Date().toISOString() }).eq("id", dealId);
    if (error) throw new Error(error.message);
    await logActivity({
      type: ACT_TYPE[input.channel], contact_id: d.contact_id, deal_id: dealId, actor_id: p.id,
      title: `Follow-up #${n}: ${CHANNEL_LABEL[input.channel]}`, body: input.note?.trim() || null,
      metadata: { warm: "follow_up", channel: input.channel, n },
    });
    if (input.nextAt) {
      const person = contactLabel(d.contact) || d.name;
      const { error: tErr } = await sb.from("tasks").insert({
        title: `Follow up with ${person}`, description: input.note?.trim() || null, due_at: new Date(input.nextAt).toISOString(),
        priority: "high", assignee_id: p.id, created_by: p.id, contact_id: d.contact_id, deal_id: dealId,
      });
      if (tErr) throw new Error(tErr.message);
    }
    if (input.note?.trim()) await sb.from("deals").update({ notes: input.note.trim() }).eq("id", dealId).is("notes", null);
    revalidateWarm();
    return { count: n };
  });
}

/** Send an SMS/email template as a follow-up, then log it and schedule the next one. */
export async function sendFollowUpTemplateAction(dealId: string, templateId: string, nextAt: string | null) {
  return safe(async () => {
    await me();
    const d = await warmDeal(dealId);
    const sent = await sendTemplateAction({ contactId: d.contact_id, templateId });
    if (!sent.ok) throw new Error(sent.error);
    const r = await logFollowUpAction(dealId, { channel: sent.data.channel === "sms" ? "text" : "email", note: null, nextAt });
    if (!r.ok) throw new Error(r.error);
    return { channel: sent.data.channel };
  });
}

/** Warm → Booked (or Lost), closing the open reminder. */
export async function closeWarmAction(dealId: string, outcome: "booked" | "lost", reason?: string | null) {
  return safe(async () => {
    const p = await me();
    const d = await warmDeal(dealId);
    const r = await moveDealStage(dealId, await stageId(outcome), outcome === "lost" ? reason?.trim() || "Not interested" : null);
    if (!r.ok) throw new Error(r.error);
    const sb = await createClient();
    await sb.from("tasks").update({ completed_at: new Date().toISOString() }).eq("contact_id", d.contact_id).is("completed_at", null);
    await logActivity({ type: "stage_change", contact_id: d.contact_id, deal_id: dealId, actor_id: p.id,
      title: outcome === "booked" ? "Warm → Booked" : "Warm → Lost", body: outcome === "lost" ? reason?.trim() || null : null, metadata: { warm: outcome } });
    revalidateWarm();
    return null;
  });
}

export interface FollowUpRow {
  id: string; name: string; warm_at: string | null; follow_up_count: number; last_touch_at: string | null; notes: string | null;
  contact: { id: string; first_name: string | null; last_name: string | null; email: string | null; phone: string | null; sms_opt_out: boolean; company: { name: string } | null } | null;
  next: { id: string; title: string; due_at: string | null; description: string | null } | null;
  last_note: { notes: string; started_at: string } | null;
}
export interface Inputs { dials: number; conversations: number; warmAdded: number; followUps: number; messages: number; booked: number }

/** Warm deals with their next reminder and latest call note, plus today's / this week's inputs. */
export async function followUpsAction() {
  return safe(async () => {
    const p = await me();
    const sb = await createClient();
    const warm = await stageId("warm");
    const { data: deals, error } = await sb.from("deals")
      .select("id, name, warm_at, follow_up_count, last_touch_at, notes, contact:contacts(id, first_name, last_name, email, phone, sms_opt_out, company:companies(name))")
      .eq("stage_id", warm).limit(1000);
    if (error) throw new Error(error.message);
    const rows = (deals ?? []) as unknown as Omit<FollowUpRow, "next" | "last_note">[];
    const cids = rows.map((r) => r.contact?.id).filter(Boolean) as string[];
    const next = new Map<string, FollowUpRow["next"]>();
    const lastNote = new Map<string, FollowUpRow["last_note"]>();
    for (let i = 0; i < cids.length; i += 200) {
      const part = cids.slice(i, i + 200);
      const [{ data: tasks }, { data: calls }] = await Promise.all([
        sb.from("tasks").select("id, title, due_at, description, contact_id").in("contact_id", part).is("completed_at", null).order("due_at", { ascending: true, nullsFirst: false }),
        sb.from("calls").select("contact_id, notes, started_at").in("contact_id", part).not("notes", "is", null).neq("notes", "").order("started_at", { ascending: false }),
      ]);
      for (const t of tasks ?? []) if (!next.has(t.contact_id)) next.set(t.contact_id, { id: t.id, title: t.title, due_at: t.due_at, description: t.description });
      for (const c of calls ?? []) if (!lastNote.has(c.contact_id)) lastNote.set(c.contact_id, { notes: c.notes, started_at: c.started_at });
    }
    const list: FollowUpRow[] = rows.map((r) => ({ ...r, next: next.get(r.contact?.id ?? "") ?? null, last_note: lastNote.get(r.contact?.id ?? "") ?? null }));

    // Inputs (yours), today and this week.
    const week = torontoWeekStart(), today = torontoMidnight(0);
    const [{ data: wCalls }, { data: wActs }, { data: wMsgs }, { data: wBooked }] = await Promise.all([
      sb.from("calls").select("started_at, duration_sec, notes").eq("user_id", p.id).eq("direction", "outbound").gte("started_at", week.toISOString()).limit(5000),
      sb.from("activities").select("created_at, metadata").eq("actor_id", p.id).in("metadata->>warm", ["added", "follow_up", "booked"]).gte("created_at", week.toISOString()).limit(5000),
      sb.from("messages").select("created_at").eq("sent_by", p.id).eq("direction", "outbound").gte("created_at", week.toISOString()).limit(5000),
      sb.from("activities").select("created_at").eq("type", "meeting").like("title", "Booked:%").gte("created_at", week.toISOString()).limit(1000),
    ]);
    const tally = (since: Date): Inputs => {
      const after = (t: string) => new Date(t) >= since;
      const calls = (wCalls ?? []).filter((c) => after(c.started_at));
      const acts = (wActs ?? []).filter((a) => after(a.created_at));
      const warmOf = (a: { metadata: unknown }) => (a.metadata as { warm?: string } | null)?.warm;
      return {
        dials: calls.length,
        conversations: calls.filter((c) => (c.duration_sec ?? 0) >= 15 || !!c.notes?.trim()).length,
        warmAdded: acts.filter((a) => warmOf(a) === "added").length,
        followUps: acts.filter((a) => warmOf(a) === "follow_up").length,
        messages: (wMsgs ?? []).filter((m) => after(m.created_at)).length,
        booked: (wBooked ?? []).filter((b) => after(b.created_at)).length + acts.filter((a) => warmOf(a) === "booked").length,
      };
    };
    return { rows: list, today: tally(today), week: tally(week) };
  });
}

/** How many warm people are due for a follow-up by the end of today (sidebar badge). */
export async function followUpCountAction() {
  return safe(async () => {
    await me();
    const sb = await createClient();
    const { data: deals } = await sb.from("deals").select("contact_id").eq("stage_id", await stageId("warm")).not("contact_id", "is", null).limit(1000);
    const cids = [...new Set((deals ?? []).map((d) => d.contact_id as string))];
    if (!cids.length) return 0;
    const due = new Set<string>();
    for (let i = 0; i < cids.length; i += 200) {
      const { data } = await sb.from("tasks").select("contact_id").in("contact_id", cids.slice(i, i + 200)).is("completed_at", null).lte("due_at", endOfTodayToronto().toISOString());
      for (const t of data ?? []) due.add(t.contact_id as string);
    }
    return due.size;
  });
}
