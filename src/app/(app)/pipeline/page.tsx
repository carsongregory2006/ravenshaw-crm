import { createClient } from "@/lib/supabase/server";
import { requireProfile } from "@/lib/auth";
import { PipelineView, type PipelineCard } from "./pipeline-view";
import type { PipelineStage } from "@/lib/types";

export const metadata = { title: "Pipeline" };

export default async function PipelinePage() {
  await requireProfile();
  const supabase = await createClient();
  const [{ data: deals }, { data: stages }] = await Promise.all([
    supabase.from("deals")
      .select("id, name, stage_id, appointment_at, notes, amount_one_time, amount_recurring, updated_at, created_at, follow_up_count, contact:contacts(id, first_name, last_name, email, phone, custom_fields, company:companies(name, website))")
      .order("appointment_at", { ascending: true, nullsFirst: false }).order("created_at", { ascending: false }).limit(3000),
    supabase.from("pipeline_stages").select("*").order("position"),
  ]);
  // Next open reminder for each person (Warm follow-ups, dialer callbacks).
  const cards = (deals as unknown as PipelineCard[]) ?? [];
  const warm = new Set((stages ?? []).filter((s) => ["warm", "warm_later", "warm_old"].includes(s.key)).map((s) => s.id));
  const cids = cards.filter((c) => warm.has(c.stage_id) && c.contact).map((c) => c.contact!.id);
  const next = new Map<string, string>();
  for (let i = 0; i < cids.length; i += 200) {
    const { data } = await supabase.from("tasks").select("contact_id, due_at").in("contact_id", cids.slice(i, i + 200)).is("completed_at", null).not("due_at", "is", null).order("due_at");
    for (const t of data ?? []) if (!next.has(t.contact_id)) next.set(t.contact_id, t.due_at);
  }
  return <PipelineView cards={cards.map((c) => ({ ...c, next_follow_up: c.contact ? next.get(c.contact.id) ?? null : null }))} stages={(stages as PipelineStage[]) ?? []} />;
}
