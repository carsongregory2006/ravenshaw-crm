import "server-only";
import { createHash, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { createAdminClient } from "@/lib/supabase/admin";
import { toE164 } from "@/lib/utils";

type Admin = ReturnType<typeof createAdminClient>;
const chunk = <T,>(xs: T[], n: number) => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));

// ───────── Auth ─────────

/** True when the request carries `Authorization: Bearer <LEADS_API_KEY>`. */
export function authorized(req: Request) {
  const key = process.env.LEADS_API_KEY;
  const header = req.headers.get("authorization") ?? "";
  if (!key || !header.startsWith("Bearer ")) return false;
  const h = (s: string) => createHash("sha256").update(s).digest();
  return timingSafeEqual(h(header.slice(7).trim()), h(key));
}
export const unauthorized = () => NextResponse.json({ error: "unauthorized" }, { status: 401 });

// ───────── Normalizing ─────────

/** E.164 (+1… for 10-digit North American numbers), or null if it isn't a dialable number. */
export function normPhone(raw?: string | null) {
  const p = toE164(raw?.trim() || null);
  return p && /^\+[1-9]\d{10,14}$/.test(p) ? p : null;
}

/** "https://www.GreenCo.ca/about?x" → "greenco.ca". */
export function normDomain(raw?: string | null) {
  if (!raw?.trim()) return null;
  const d = raw.trim().toLowerCase().replace(/^[a-z][a-z0-9+.-]*:\/\//, "").replace(/^www\./, "").split(/[/?#]/)[0].split(":")[0].replace(/\.$/, "");
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(d) ? d : null;
}

// ───────── Duplicate lookup ─────────

/** Which of these phones / domains are already in the CRM (contacts or companies). */
export async function findExisting(sb: Admin, phones: string[], domains: string[]) {
  const phonesHit = new Set<string>(), domainsHit = new Set<string>();
  for (const part of chunk([...new Set(phones)], 200)) {
    const [c, co] = await Promise.all([
      sb.from("contacts").select("phone").in("phone", part),
      sb.from("companies").select("phone").in("phone", part),
    ]);
    if (c.error) throw new Error(c.error.message);
    if (co.error) throw new Error(co.error.message);
    for (const r of [...(c.data ?? []), ...(co.data ?? [])]) if (r.phone) phonesHit.add(r.phone);
  }
  for (const part of chunk([...new Set(domains)], 50)) {
    const or = part.flatMap((d) => [`domain.eq.${d}`, `website.ilike.*${d}*`]).join(",");
    const { data, error } = await sb.from("companies").select("domain, website").or(or);
    if (error) throw new Error(error.message);
    for (const r of data ?? []) for (const v of [normDomain(r.domain), normDomain(r.website)]) if (v && part.includes(v)) domainsHit.add(v);
  }
  return { phones: phonesHit, domains: domainsHit };
}

// ───────── Import ─────────

const s = (max: number) => z.string().trim().max(max).optional().nullable();
const lead = z.object({
  company: s(300), contact: s(200), title: s(200), phone: z.union([z.string(), z.number()]).optional().nullable(),
  email: s(300), website: s(500), city: s(200), segment: s(200),
  headcount: z.union([z.string().max(50), z.number()]).optional().nullable(),
  signals: z.union([z.string().max(5000), z.array(z.string().max(1000)).max(50)]).optional().nullable(),
  notes: s(5000),
}).passthrough();
export const importSchema = z.object({
  source: z.string().trim().min(1).max(100),
  list: z.string().trim().max(200).optional().nullable(),
  leads: z.array(z.unknown()).min(1).max(500, "Max 500 leads per request"),
});

const torontoDate = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Toronto", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());

export async function importLeads(body: z.infer<typeof importSchema>) {
  const sb = createAdminClient();
  const errors: { row: number; reason: string }[] = [];
  type Row = z.infer<typeof lead> & { row: number; e164: string; domain: string | null };
  const rows: Row[] = [];

  body.leads.forEach((raw, row) => {
    const p = lead.safeParse(raw);
    if (!p.success) { errors.push({ row, reason: `invalid ${p.error.issues[0]?.path.join(".") || "lead"}` }); return; }
    const l = p.data;
    if (!l.company) { errors.push({ row, reason: "company is required" }); return; }
    if (l.phone == null || String(l.phone).trim() === "") { errors.push({ row, reason: "phone is required" }); return; }
    const e164 = normPhone(String(l.phone));
    if (!e164) { errors.push({ row, reason: "invalid phone" }); return; }
    if (l.email && !z.email().safeParse(l.email).success) { errors.push({ row, reason: "invalid email" }); return; }
    rows.push({ ...l, row, e164, domain: normDomain(l.website) });
  });

  const existing = await findExisting(sb, rows.map((r) => r.e164), rows.map((r) => r.domain).filter((d): d is string => !!d));
  let skipped = 0;
  const seenP = new Set<string>(), seenD = new Set<string>();
  const fresh = rows.filter((r) => {
    const dup = existing.phones.has(r.e164) || seenP.has(r.e164) || (r.domain && (existing.domains.has(r.domain) || seenD.has(r.domain)));
    seenP.add(r.e164);
    if (r.domain) seenD.add(r.domain);
    if (dup) skipped++;
    return !dup;
  });
  if (!fresh.length) return { added: 0, skipped_duplicates: skipped, errors, list: null as string | null };

  // List: reuse the named one (not archived) or create it.
  const listName = body.list?.trim() || `${body.source} ${torontoDate()}`;
  const { data: found } = await sb.from("lead_lists").select("id").eq("name", listName).is("archived_at", null).order("created_at").limit(1);
  let listId = found?.[0]?.id as string | undefined;
  if (!listId) {
    const { data, error } = await sb.from("lead_lists").insert({ name: listName, source: "api", created_by: null }).select("id").single();
    if (error) throw new Error(error.message);
    listId = data.id as string;
  }
  const { data: last } = await sb.from("lead_list_items").select("position").eq("list_id", listId).order("position", { ascending: false }).limit(1);
  let pos = (last?.[0]?.position ?? -1) + 1;

  let added = 0;
  for (const part of chunk(fresh, 250)) {
    const employees = (h: unknown) => { const n = typeof h === "number" ? h : /^\d+$/.test(String(h ?? "").trim()) ? Number(h) : NaN; return Number.isInteger(n) && n >= 0 && n < 1e7 ? n : null; };
    const { data: cos, error: coErr } = await sb.from("companies").insert(part.map((r) => ({
      name: r.company!, website: r.website || null, domain: r.domain, phone: r.e164, industry: r.segment || null, employees: employees(r.headcount),
    }))).select("id, phone");
    if (coErr) throw new Error(coErr.message);
    const companyBy = new Map((cos ?? []).map((c) => [c.phone as string, c.id as string]));

    const { data: contacts, error: cErr } = await sb.from("contacts").insert(part.map((r) => {
      const bits = (r.contact ?? "").split(/\s+/).filter(Boolean);
      const signals = Array.isArray(r.signals) ? r.signals.join("; ") : r.signals;
      const custom = Object.fromEntries(Object.entries({ city: r.city, segment: r.segment, headcount: r.headcount, signals, website: r.website })
        .map(([k, v]) => [k, v == null ? "" : String(v).trim()]).filter(([, v]) => v));
      return {
        first_name: bits.shift() || null, last_name: bits.join(" ") || null, title: r.title || null,
        email: r.email?.toLowerCase() || null, phone: r.e164, company_id: companyBy.get(r.e164) ?? null,
        status: "lead", source: body.source, tags: ["cold-call"], custom_fields: custom,
      };
    })).select("id, phone");
    if (cErr) throw new Error(cErr.message);
    const contactBy = new Map((contacts ?? []).map((c) => [c.phone as string, c.id as string]));

    const items = part.filter((r) => contactBy.has(r.e164)).map((r) => ({ list_id: listId, contact_id: contactBy.get(r.e164)!, notes: r.notes || null, status: "pending", position: pos++ }));
    const { error: iErr } = await sb.from("lead_list_items").upsert(items, { onConflict: "list_id,contact_id", ignoreDuplicates: true });
    if (iErr) throw new Error(iErr.message);
    added += items.length;

    const notes = items.filter((it) => it.notes).map((it) => ({ type: "note", contact_id: it.contact_id, title: `Note (${body.source})`, body: it.notes }));
    if (notes.length) await sb.from("activities").insert(notes);
  }
  return { added, skipped_duplicates: skipped, errors, list: listName };
}

// ───────── Existing ─────────

/** Every known lead: company name, normalized phone, website domain. */
export async function existingLeads() {
  const sb = createAdminClient();
  const out: { company: string | null; phone: string | null; domain: string | null }[] = [];
  const covered = new Set<string>();
  for (let page = 0; ; page++) {
    const { data, error } = await sb.from("contacts").select("id, phone, company:companies(id, name, phone, website, domain)")
      .order("id").range(page * 1000, page * 1000 + 999);
    if (error) throw new Error(error.message);
    for (const c of (data ?? []) as unknown as { phone: string | null; company: { id: string; name: string; phone: string | null; website: string | null; domain: string | null } | null }[]) {
      const phone = normPhone(c.phone) ?? normPhone(c.company?.phone);
      const domain = normDomain(c.company?.domain) ?? normDomain(c.company?.website);
      if (c.company) covered.add(c.company.id);
      if (phone || domain) out.push({ company: c.company?.name ?? null, phone, domain });
    }
    if ((data ?? []).length < 1000) break;
  }
  for (let page = 0; ; page++) {
    const { data, error } = await sb.from("companies").select("id, name, phone, website, domain").order("id").range(page * 1000, page * 1000 + 999);
    if (error) throw new Error(error.message);
    for (const co of data ?? []) {
      if (covered.has(co.id)) continue;
      const phone = normPhone(co.phone), domain = normDomain(co.domain) ?? normDomain(co.website);
      if (phone || domain) out.push({ company: co.name, phone, domain });
    }
    if ((data ?? []).length < 1000) break;
  }
  return out;
}
