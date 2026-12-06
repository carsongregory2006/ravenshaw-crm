"use client";
import { PhoneOutgoing } from "lucide-react";
import { Select } from "@/components/ui/input";
import { cn, lineLabel } from "@/lib/utils";

/** "local" = local presence (match each lead's area code), otherwise one of our numbers. */
export type CallerChoice = string;

/** One line saying exactly which number will show on the lead's phone. */
export function callerSummary(choice: CallerChoice, defaultLine: string | null) {
  if (choice === "local") return `Local presence: your number closest to each lead's area code${defaultLine ? `, else ${lineLabel(defaultLine)}` : ""}`;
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
