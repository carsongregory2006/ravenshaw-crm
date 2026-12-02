import { requireAdmin } from "@/lib/auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { rangeFrom } from "@/lib/marketing";
import { freebieFunnels } from "@/lib/funnel-data";
import { FreebiesView } from "./freebies-view";

export const metadata = { title: "Marketing · Free offers" };
export const dynamic = "force-dynamic";

export default async function FreebiesPage({ searchParams }: { searchParams: Promise<{ days?: string }> }) {
  await requireAdmin();
  const { days, from, to } = rangeFrom(Number((await searchParams).days));
  const rows = await freebieFunnels(createAdminClient(), `${from}T00:00:00`, `${to}T23:59:59.999`);
  return <FreebiesView days={days} rows={rows} />;
}
