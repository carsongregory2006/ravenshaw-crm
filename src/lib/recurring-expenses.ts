import "server-only";
import { addMonths, format, getDaysInMonth, parseISO, setDate, startOfMonth } from "date-fns";
import type { SupabaseClient } from "@supabase/supabase-js";

type Row = {
  id: string; date: string; amount: number; vendor: string | null; description: string | null; pl_class: string;
  category: string | null; client_id: string | null; recurring: boolean; recurring_source_id: string | null; created_by: string | null;
};

/** Same day of month as the series' first entry, clamped to the month's length (Jan 31 → Feb 28). */
function dayInMonth(month: Date, day: number) {
  return setDate(month, Math.min(day, getDaysInMonth(month)));
}

/**
 * Adds this month's copy of every monthly recurring expense (and any months missed since).
 * A series is the first entry (recurring_source_id null) plus its copies. Copies use the latest entry's
 * amount and details, so editing the newest month carries forward. Only months after the latest entry
 * are added, so deleting a month by hand doesn't bring it back. Untick "Recurring" to stop a series.
 */
export async function materializeRecurringExpenses(sb: SupabaseClient, today = new Date()) {
  const { data: sources, error } = await sb.from("expenses").select("id, date").eq("recurring", true).is("recurring_source_id", null);
  if (error) throw new Error(error.message);
  if (!sources?.length) return { added: 0 };

  const ids = sources.map((s) => s.id as string);
  const { data: copies, error: e2 } = await sb.from("expenses").select("*").in("recurring_source_id", ids);
  if (e2) throw new Error(e2.message);
  const { data: firsts, error: e3 } = await sb.from("expenses").select("*").in("id", ids);
  if (e3) throw new Error(e3.message);

  const todayStr = format(today, "yyyy-MM-dd");
  const inserts: Record<string, unknown>[] = [];
  for (const first of (firsts ?? []) as Row[]) {
    const series = [first, ...((copies ?? []) as Row[]).filter((c) => c.recurring_source_id === first.id)];
    const latest = series.reduce((a, b) => (b.date > a.date ? b : a));
    const day = parseISO(first.date).getDate();
    for (let m = addMonths(startOfMonth(parseISO(latest.date)), 1); ; m = addMonths(m, 1)) {
      const date = format(dayInMonth(m, day), "yyyy-MM-dd");
      if (date > todayStr) break;
      inserts.push({
        date, amount: latest.amount, vendor: latest.vendor, description: latest.description, pl_class: latest.pl_class,
        category: latest.category, client_id: latest.client_id, recurring: true, recurring_source_id: first.id, created_by: first.created_by,
      });
    }
  }
  if (!inserts.length) return { added: 0 };
  const { error: e4 } = await sb.from("expenses").upsert(inserts, { onConflict: "recurring_source_id,date", ignoreDuplicates: true });
  if (e4) throw new Error(e4.message);
  return { added: inserts.length };
}
