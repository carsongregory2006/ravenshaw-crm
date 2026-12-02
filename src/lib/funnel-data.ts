import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";

/*
 * Read-only data for the free-template funnel and newsletter.
 * The funnel app (templates.ravenshawai.com) writes these tables in this same Supabase project:
 * leads, events, email_sends, newsletter_issues, newsletter_sends.
 */

type Res<T> = { data: T[] | null; error: { message: string } | null };

/** PostgREST returns at most 1,000 rows per request, so page through. */
export async function fetchAll<T>(page: (from: number, to: number) => PromiseLike<Res<T>>): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await page(from, from + 999);
    if (error) throw new Error(error.message);
    out.push(...(data ?? []));
    if (!data || data.length < 1000) break;
  }
  return out;
}

export const PHASES = [
  { id: "launch", stage: 1, name: "Launch", revenue: "$0–10k/mo" },
  { id: "systems", stage: 2, name: "Systems", revenue: "$10–30k/mo" },
  { id: "scale", stage: 3, name: "Scale", revenue: "$30–60k/mo" },
  { id: "wealth", stage: 4, name: "Wealth", revenue: "$60–100k+/mo" },
] as const;

export const FUNNEL_APP = "https://templates.ravenshawai.com";

// ---------------------------------------------------------------- free offers
export interface FreebieFunnel {
  slug: string; name: string;
  visitors: number; clicked: number; step1: number; optedIn: number; opened: number; auditLink: number; auditApplied: number;
  sources: { source: string; visitors: number; optedIn: number }[];
}

type Ev = { type: string; freebie_slug: string | null; lead_id: string | null; meta: Record<string, string | null> | null };

export async function freebieFunnels(db: SupabaseClient, fromTs: string, toTs: string): Promise<FreebieFunnel[]> {
  const [pages, events, leads, allLeads] = await Promise.all([
    db.from("landing_pages").select("slug, name").like("slug", "template-%").neq("status", "archived"),
    fetchAll<Ev>((a, b) => db.from("events").select("type, freebie_slug, lead_id, meta").in("type", ["page_view", "cta_click", "form_step1", "template_click", "offer_click", "audit_application"]).gte("created_at", fromTs).lte("created_at", toTs).order("id").range(a, b)),
    fetchAll<{ freebie_slug: string; utm_source: string | null }>((a, b) => db.from("leads").select("freebie_slug, utm_source").gte("created_at", fromTs).lte("created_at", toTs).order("created_at").range(a, b)),
    fetchAll<{ id: string; freebie_slug: string }>((a, b) => db.from("leads").select("id, freebie_slug").order("created_at").range(a, b)),
  ]);
  const leadSlug = new Map(allLeads.map((l) => [l.id, l.freebie_slug]));
  const names = new Map((pages.data ?? []).map((p) => [p.slug.replace(/^template-/, ""), (p.name as string).replace(/^Free [^:]+:\s*/, "")]));
  names.delete("ai-audit");

  const slugs = [...names.keys()];
  const distinct = () => new Map<string, Set<string>>();
  const visitors = distinct(), clicked = distinct(), step1 = distinct(), opened = distinct(), auditLink = distinct(), auditApplied = distinct();
  const add = (m: Map<string, Set<string>>, slug: string | null | undefined, key: string | null | undefined) => { if (!slug || !key) return; (m.get(slug) ?? m.set(slug, new Set()).get(slug)!).add(key); };
  const srcVisits = new Map<string, Map<string, Set<string>>>();
  for (const e of events) {
    const vid = e.meta?.vid ?? null;
    if (e.type === "page_view") { add(visitors, e.freebie_slug, vid); if (e.freebie_slug) { const src = e.meta?.utm_source || "(direct)"; const m = srcVisits.get(e.freebie_slug) ?? srcVisits.set(e.freebie_slug, new Map()).get(e.freebie_slug)!; (m.get(src) ?? m.set(src, new Set()).get(src)!).add(vid ?? Math.random().toString()); } }
    else if (e.type === "cta_click") add(clicked, e.freebie_slug, vid);
    else if (e.type === "form_step1") add(step1, e.freebie_slug, vid);
    else if (e.type === "template_click") add(opened, e.freebie_slug, e.lead_id);
    else if (e.type === "offer_click") add(auditLink, e.lead_id ? leadSlug.get(e.lead_id) : null, e.lead_id);
    else if (e.type === "audit_application") add(auditApplied, e.lead_id ? leadSlug.get(e.lead_id) : null, e.lead_id);
  }
  const optedBy = new Map<string, number>(); const optedSrc = new Map<string, Map<string, number>>();
  for (const l of leads) {
    optedBy.set(l.freebie_slug, (optedBy.get(l.freebie_slug) ?? 0) + 1);
    const src = l.utm_source || "(direct)"; const m = optedSrc.get(l.freebie_slug) ?? optedSrc.set(l.freebie_slug, new Map()).get(l.freebie_slug)!; m.set(src, (m.get(src) ?? 0) + 1);
  }
  return slugs.map((slug) => {
    const srcs = new Set([...(srcVisits.get(slug)?.keys() ?? []), ...(optedSrc.get(slug)?.keys() ?? [])]);
    return {
      slug, name: names.get(slug)!,
      visitors: visitors.get(slug)?.size ?? 0, clicked: clicked.get(slug)?.size ?? 0, step1: step1.get(slug)?.size ?? 0,
      optedIn: optedBy.get(slug) ?? 0, opened: opened.get(slug)?.size ?? 0, auditLink: auditLink.get(slug)?.size ?? 0, auditApplied: auditApplied.get(slug)?.size ?? 0,
      sources: [...srcs].map((source) => ({ source, visitors: srcVisits.get(slug)?.get(source)?.size ?? 0, optedIn: optedSrc.get(slug)?.get(source) ?? 0 })).sort((a, b) => b.optedIn - a.optedIn || b.visitors - a.visitors),
    };
  }).sort((a, b) => b.visitors - a.visitors || a.name.localeCompare(b.name));
}

// ---------------------------------------------------------------- newsletter
export interface IssueRow { id: string; phase: string; position: number; subject: string; status: string; sent: number; opened: number; clicks: number }
export interface NewsletterData {
  stages: { id: string; stage: number; name: string; revenue: string; subscribers: number; selfPicked: number; live: number; written: number; outOfIssues: number }[];
  noStage: number; sent: number; clicks: number; opens: number; liveIssues: number; issues: IssueRow[]; unsubscribed: number;
}

export async function newsletterData(db: SupabaseClient, fromTs: string, toTs: string): Promise<NewsletterData> {
  const [leads, issues, sendsAll, evs] = await Promise.all([
    fetchAll<{ id: string; phase: string | null; phase_source: string | null; unsubscribed_at: string | null; created_at: string }>((a, b) => db.from("leads").select("id, phase, phase_source, unsubscribed_at, created_at").order("created_at").range(a, b)),
    fetchAll<{ id: string; phase: string; position: number; subject: string; status: string }>((a, b) => db.from("newsletter_issues").select("id, phase, position, subject, status").order("position").range(a, b)),
    fetchAll<{ lead_id: string; issue_id: string; sent_at: string }>((a, b) => db.from("newsletter_sends").select("lead_id, issue_id, sent_at").order("id").range(a, b)),
    fetchAll<{ type: string; meta: Record<string, string | null> | null }>((a, b) => db.from("events").select("type, meta").in("type", ["newsletter_cta_click", "email_opened"]).gte("created_at", fromTs).lte("created_at", toTs).order("id").range(a, b)),
  ]);
  const active = leads.filter((l) => !l.unsubscribed_at);
  const sendsInRange = sendsAll.filter((s) => s.sent_at >= fromTs && s.sent_at <= toTs);
  const sentBy = new Map<string, number>(); for (const s of sendsInRange) sentBy.set(s.issue_id, (sentBy.get(s.issue_id) ?? 0) + 1);
  const clickBy = new Map<string, number>(), openBy = new Map<string, number>();
  for (const e of evs) {
    if (e.type === "newsletter_cta_click" && e.meta?.issue_id) clickBy.set(e.meta.issue_id, (clickBy.get(e.meta.issue_id) ?? 0) + 1);
    if (e.type === "email_opened" && e.meta?.newsletter_issue) openBy.set(e.meta.newsletter_issue, (openBy.get(e.meta.newsletter_issue) ?? 0) + 1);
  }
  const liveByPhase = new Map<string, Set<string>>();
  for (const i of issues) if (i.status === "live") (liveByPhase.get(i.phase) ?? liveByPhase.set(i.phase, new Set()).get(i.phase)!).add(i.id);
  const sentByLead = new Map<string, Set<string>>(); for (const s of sendsAll) (sentByLead.get(s.lead_id) ?? sentByLead.set(s.lead_id, new Set()).get(s.lead_id)!).add(s.issue_id);
  const cutoff = new Date(Date.now() - 15 * 86400000).toISOString();

  return {
    stages: PHASES.map((p) => {
      const subs = active.filter((l) => l.phase === p.id);
      const live = liveByPhase.get(p.id) ?? new Set<string>();
      const out = live.size ? subs.filter((l) => l.created_at <= cutoff && [...live].every((id) => sentByLead.get(l.id)?.has(id))).length : 0;
      return { ...p, subscribers: subs.length, selfPicked: subs.filter((l) => l.phase_source === "self").length, live: live.size, written: issues.filter((i) => i.phase === p.id).length, outOfIssues: out };
    }),
    noStage: active.filter((l) => !l.phase).length,
    unsubscribed: leads.filter((l) => l.unsubscribed_at && l.unsubscribed_at >= fromTs).length,
    sent: sendsInRange.length,
    clicks: [...clickBy.values()].reduce((a, b) => a + b, 0),
    opens: [...openBy.values()].reduce((a, b) => a + b, 0),
    liveIssues: issues.filter((i) => i.status === "live").length,
    issues: issues.map((i) => ({ ...i, sent: sentBy.get(i.id) ?? 0, opened: openBy.get(i.id) ?? 0, clicks: clickBy.get(i.id) ?? 0 })),
  };
}
