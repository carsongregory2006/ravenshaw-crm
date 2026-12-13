import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { logActivity } from "@/lib/activity";
import { emitEvent } from "@/lib/events";
import { contactLabel } from "@/lib/utils";
import { nextFollowUpAt } from "@/lib/warm-cadence";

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
