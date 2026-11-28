import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { DAILY_TZ, todayLocal } from "@/lib/daily";
import { computeStats, type CallLite, type DialStats } from "@/lib/dialer/stats";

export const TEAM_RANGES = { today: "Today", "7": "Last 7 days", "30": "Last 30 days" } as const;
export type TeamRange = keyof typeof TEAM_RANGES;

/** UTC instant of local midnight (Montreal time) `daysBack` days ago. */
function localMidnight(daysBack: number) {
  const day = todayLocal(new Date(Date.now() - daysBack * 86400000));
  // Offset of Montreal from UTC at that date, e.g. "GMT-5".
  const off = new Intl.DateTimeFormat("en-US", { timeZone: DAILY_TZ, timeZoneName: "shortOffset" })
    .formatToParts(new Date(`${day}T12:00:00Z`)).find((p) => p.type === "timeZoneName")?.value ?? "GMT-5";
  const m = off.match(/GMT([+-])(\d+)(?::(\d+))?/);
  const mins = m ? (m[1] === "-" ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3] ?? 0)) : -300;
  return new Date(new Date(`${day}T00:00:00Z`).getTime() - mins * 60000);
}

export const rangeStart = (r: TeamRange) => localMidnight(r === "today" ? 0 : Number(r) - 1);

type CallRow = CallLite & { id: string; user_id: string | null; contact_id: string | null; dial_session_id: string | null };
type SessionRow = { id: string; user_id: string | null; started_at: string; ended_at: string | null; name: string | null; queue: string[]; position: number };

export interface MemberStats {
  id: string;
  name: string;
  email: string;
  avatar_url: string | null;
  role: string;
  stats: DialStats;
  dialHours: number;
  lastCallAt: string | null;
  live: { session: string | null; progress: string } | null;
  lists: { id: string; name: string; total: number; pending: number }[];
}

export interface RecentCall {
  id: string; at: string; rep: string; lead: string; contactId: string | null; disposition: string | null; durationSec: number | null; connected: boolean;
}

/** Per-person calling output for the Team page. Uses the admin client: call only after checking the viewer is staff. */
export async function teamStats(db: SupabaseClient, range: TeamRange) {
  const from = rangeStart(range).toISOString();

  const calls: CallRow[] = [];
  for (let page = 0; page < 30; page++) {
    const { data } = await db.from("calls").select("id, user_id, contact_id, dial_session_id, started_at, duration_sec, status, disposition, from_number")
      .eq("direction", "outbound").gte("started_at", from).order("started_at", { ascending: false }).range(page * 1000, page * 1000 + 999);
    calls.push(...((data ?? []) as CallRow[]));
    if (!data || data.length < 1000) break;
  }

  const [{ data: profiles }, { data: sessions }, { data: open }, { data: lists }, { data: last }] = await Promise.all([
    db.from("profiles").select("id, full_name, email, avatar_url, role").eq("is_active", true).order("full_name"),
    db.from("dial_sessions").select("id, user_id, started_at, ended_at, name, queue, position").gte("started_at", from).limit(2000),
    // A session still open and started in the last 6 hours counts as "dialing now".
    db.from("dial_sessions").select("id, user_id, started_at, ended_at, name, queue, position").is("ended_at", null)
      .gte("started_at", new Date(Date.now() - 6 * 3600000).toISOString()).order("started_at", { ascending: false }),
    db.from("lead_lists").select("id, name, assigned_to").is("archived_at", null).not("assigned_to", "is", null),
    db.from("calls").select("user_id, started_at").eq("direction", "outbound").not("user_id", "is", null).order("started_at", { ascending: false }).limit(500),
  ]);

  // Progress on assigned lists.
  const listIds = (lists ?? []).map((l) => l.id);
  const counts = new Map<string, { total: number; pending: number }>();
  for (let page = 0; listIds.length && page < 50; page++) {
    const { data } = await db.from("lead_list_items").select("list_id, status").in("list_id", listIds).range(page * 1000, page * 1000 + 999);
    for (const it of data ?? []) {
      const c = counts.get(it.list_id) ?? { total: 0, pending: 0 };
      c.total++;
      if (it.status === "pending") c.pending++;
      counts.set(it.list_id, c);
    }
    if (!data || data.length < 1000) break;
  }

  const lastCall = new Map<string, string>();
  for (const c of last ?? []) if (c.user_id && !lastCall.has(c.user_id)) lastCall.set(c.user_id, c.started_at);
  // A call in the last 15 minutes also counts as live, even outside a session.
  const recentCutoff = Date.now() - 15 * 60000;

  const members: MemberStats[] = (profiles ?? []).map((p) => {
    const mine = calls.filter((c) => c.user_id === p.id);
    const mySessions = ((sessions ?? []) as SessionRow[]).filter((s) => s.user_id === p.id);
    const sessionSec = mySessions.reduce((a, s) => a + ((s.ended_at ? new Date(s.ended_at).getTime() : Math.min(Date.now(), new Date(s.started_at).getTime() + 6 * 3600000)) - new Date(s.started_at).getTime()) / 1000, 0);
    const sessionDials = mine.filter((c) => c.dial_session_id).length;
    const stats = { ...computeStats(mine), durationSec: sessionSec, dialsPerHour: sessionSec >= 60 ? sessionDials / (sessionSec / 3600) : null };
    const openSession = ((open ?? []) as SessionRow[]).find((s) => s.user_id === p.id);
    const lc = lastCall.get(p.id) ?? null;
    const live = openSession
      ? { session: openSession.name, progress: `${Math.min(openSession.position + 1, openSession.queue.length)}/${openSession.queue.length}` }
      : lc && new Date(lc).getTime() > recentCutoff ? { session: null, progress: "" } : null;
    return {
      id: p.id, name: p.full_name || p.email, email: p.email, avatar_url: p.avatar_url, role: p.role,
      stats, dialHours: sessionSec / 3600, lastCallAt: lc, live,
      lists: (lists ?? []).filter((l) => l.assigned_to === p.id).map((l) => ({ id: l.id, name: l.name, ...(counts.get(l.id) ?? { total: 0, pending: 0 }) })),
    };
  });

  // Recent call feed.
  const feed = calls.slice(0, 40);
  const contactIds = [...new Set(feed.map((c) => c.contact_id).filter(Boolean))] as string[];
  const { data: contacts } = contactIds.length
    ? await db.from("contacts").select("id, first_name, last_name, phone").in("id", contactIds)
    : { data: [] as { id: string; first_name: string | null; last_name: string | null; phone: string | null }[] };
  const cName = new Map((contacts ?? []).map((c) => [c.id, [c.first_name, c.last_name].filter(Boolean).join(" ") || c.phone || "Unknown"]));
  const pName = new Map(members.map((m) => [m.id, m.name]));
  const recent: RecentCall[] = feed.map((c) => ({
    id: c.id, at: c.started_at, rep: (c.user_id && pName.get(c.user_id)) || "Unknown", lead: (c.contact_id && cName.get(c.contact_id)) || "Unknown",
    contactId: c.contact_id, disposition: c.disposition, durationSec: c.duration_sec, connected: (c.duration_sec ?? 0) > 0 || c.status === "completed" || c.status === "answered",
  }));

  // People who called (or are set up to call) first, busiest at the top.
  members.sort((a, b) => b.stats.dials - a.stats.dials || Number(b.role === "sales_rep") - Number(a.role === "sales_rep") || a.name.localeCompare(b.name));
  const shown = members.filter((m) => m.stats.dials || m.role === "sales_rep" || m.lists.length || m.live);
  return { members: shown, recent, totals: computeStats(calls) };
}
