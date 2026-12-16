"use client";
import { useEffect, useState } from "react";
import { PhoneOutgoing } from "lucide-react";
import { Select } from "@/components/ui/input";
import { createClient } from "@/lib/supabase/client";
import { cn, lineLabel, localLine } from "@/lib/utils";

/** "local" = local presence (match each lead's area code), otherwise one of our numbers. */
export type CallerChoice = string;

/** One line saying exactly which number will show on the lead's phone. */
export function callerSummary(choice: CallerChoice, _defaultLine: string | null) {
  if (choice === "local") return "Local presence: your number closest to each lead's area code";
  return lineLabel(choice);
}

/** Caller ID dropdown: local presence or a fixed number. */
export function CallerSelect({ value, onChange, lines, defaultLine, healthOf, className, disabled }: {
  value: CallerChoice; onChange: (v: CallerChoice) => void; lines: string[]; defaultLine: string | null;
  healthOf?: (line: string) => number | null | undefined; className?: string; disabled?: boolean;
}) {
  return (
    <Select aria-label="Call from" value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)} className={className}>
      <option value="local">Local presence (auto-match area code)</option>
      {lines.map((l) => {
        const h = healthOf?.(l);
        return <option key={l} value={l}>{lineLabel(l)}{l === defaultLine ? " (default)" : ""}{h ? ` · health ${h}/5` : ""}</option>;
      })}
    </Select>
  );
}

/** Prominent "you're calling from" banner shown before a session starts. */
export function CallerBanner({ choice, defaultLine, className }: { choice: CallerChoice; defaultLine: string | null; className?: string }) {
  return (
    <div className={cn("flex items-start gap-2 rounded-md border border-accent/40 bg-accent/5 px-2.5 py-2 text-[13px]", className)}>
      <PhoneOutgoing className="mt-0.5 size-4 shrink-0 text-accent" />
      <div className="min-w-0">
        <div className="text-xs text-fg-3">Calling from</div>
        <div className="font-medium">{callerSummary(choice, defaultLine)}</div>
      </div>
    </div>
  );
}

/** Phone numbers of a lead list's leads (for showing which of our lines each will get). */
export function useListPhones(listId: string | null | undefined) {
  const [phones, setPhones] = useState<string[] | null>(null);
  useEffect(() => {
    if (!listId) { setPhones(null); return; }
    let live = true;
    createClient().from("lead_list_items").select("contact:contacts(phone)").eq("list_id", listId).limit(5000)
      .then(({ data }) => { if (live) setPhones((data ?? []).map((r) => (r.contact as unknown as { phone: string | null } | null)?.phone).filter(Boolean) as string[]); });
    return () => { live = false; };
  }, [listId]);
  return phones;
}

/** Local presence breakdown: which of our numbers each group of this list's leads will see. */
export function LineMix({ phones, lines, defaultLine, className }: { phones: string[] | null; lines: string[]; defaultLine: string | null; className?: string }) {
  if (!phones?.length || !lines.length) return null;
  const counts = new Map<string, number>();
  let unmatched = 0;
  for (const ph of phones) {
    const l = localLine(ph, lines, null);
    if (l) counts.set(l, (counts.get(l) ?? 0) + 1); else unmatched++;
  }
  const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  const fallback = ranked[0]?.[0] ?? defaultLine;
  if (unmatched && fallback) { counts.set(fallback, (counts.get(fallback) ?? 0) + unmatched); }
  const rows = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  return (
    <ul className={cn("space-y-0.5 text-xs text-fg-3", className)}>
      {rows.map(([l, n]) => <li key={l}><b className="font-medium text-fg">{lineLabel(l)}</b> → {n} lead{n === 1 ? "" : "s"}</li>)}
    </ul>
  );
}
