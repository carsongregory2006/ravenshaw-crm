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
      .select("id, name, stage_id, appointment_at, notes, amount_one_time, amount_recurring, updated_at, created_at, contact:contacts(id, first_name, last_name, email, phone)")
      .order("appointment_at", { ascending: true, nullsFirst: false }).order("created_at", { ascending: false }).limit(3000),
    supabase.from("pipeline_stages").select("*").order("position"),
  ]);
  return <PipelineView cards={(deals as unknown as PipelineCard[]) ?? []} stages={(stages as PipelineStage[]) ?? []} />;
}
