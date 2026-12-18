import { requireProfile } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { followUpsAction } from "@/lib/actions/pipeline";
import { FollowUpsView } from "./follow-ups-view";
import type { Template } from "@/lib/types";

export const metadata = { title: "Follow-ups" };
export const dynamic = "force-dynamic";

export default async function FollowUpsPage() {
  await requireProfile();
  const sb = await createClient();
  const [r, { data: templates }, { data: stages }] = await Promise.all([
    followUpsAction(),
    sb.from("templates").select("*").order("name"),
    sb.from("pipeline_stages").select("id, key, name").in("key", ["warm", "warm_later", "warm_old"]).order("position"),
  ]);
  if (!r.ok) throw new Error(r.error);
  return <FollowUpsView rows={r.data.rows} today={r.data.today} week={r.data.week} templates={(templates as Template[]) ?? []} sections={stages ?? []} />;
}
