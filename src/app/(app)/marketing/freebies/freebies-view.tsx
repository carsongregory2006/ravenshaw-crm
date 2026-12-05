"use client";
import * as React from "react";
import { Page, PageBody } from "@/components/ui/page";
import { Card, EmptyState, Stat } from "@/components/ui/misc";
import { Select } from "@/components/ui/input";
import { FunnelBars } from "@/components/analytics/viz";
import { MarketingHeader, fmtInt, fmtPct } from "@/components/marketing/header";
import { Gift } from "lucide-react";
import type { FreebieFunnel } from "@/lib/funnel-data";

const steps = (f: FreebieFunnel) => [
  { label: "Visitors", value: f.visitors },
  { label: "Started the quiz", value: f.clicked },
  { label: "Finished the quiz", value: f.step1 },
  { label: "Unlocked the plan (email + phone)", value: f.optedIn },
  { label: "Downloaded the PDF", value: f.opened },
  { label: "Clicked the audit link", value: f.auditLink },
  { label: "Applied for the audit", value: f.auditApplied },
];

export function FreebiesView({ days, rows }: { days: number; rows: FreebieFunnel[] }) {
  const [pick, setPick] = React.useState(rows[0]?.slug ?? "");
  const chosen = rows.find((r) => r.slug === pick) ?? rows[0];
  const total = rows.reduce((t, r) => ({ visitors: t.visitors + r.visitors, optedIn: t.optedIn + r.optedIn, auditApplied: t.auditApplied + r.auditApplied, opened: t.opened + r.opened }), { visitors: 0, optedIn: 0, auditApplied: 0, opened: 0 });
  return (
    <Page>
      <MarketingHeader days={days} title="Free offers" />
      <PageBody>
        {!rows.length ? (
          <EmptyState icon={Gift} title="No free-offer pages yet" description="Each freebie lander (templates.ravenshawai.com) shows up here once it has traffic." />
        ) : (
          <div className="space-y-4 p-3">
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
              <Stat label="Visitors" value={fmtInt(total.visitors)} />
              <Stat label="Unlocked the plan" value={fmtInt(total.optedIn)} sub={`${fmtPct(total.optedIn, total.visitors)} of visitors`} />
              <Stat label="Downloaded the PDF" value={fmtInt(total.opened)} sub={`${fmtPct(total.opened, total.optedIn)} of opt-ins`} />
              <Stat label="Applied for the audit" value={fmtInt(total.auditApplied)} sub={`${fmtPct(total.auditApplied, total.optedIn)} of opt-ins`} />
            </div>

            <Card title="Each page, side by side" padded={false}>
              <div className="overflow-x-auto">
                <table className="w-full text-[13px]">
                  <thead className="text-left text-xs text-fg-3"><tr className="border-b border-border-light">
                    <th className="px-3 py-1.5 font-medium">Freebie</th>
                    {["Visitors", "Started", "Finished", "Unlocked", "Unlock rate", "PDF", "Audit link", "Applied"].map((h) => <th key={h} className="px-3 py-1.5 text-right font-medium">{h}</th>)}
                  </tr></thead>
                  <tbody>{rows.map((r) => (
                    <tr key={r.slug} className="cursor-pointer border-b border-border-light last:border-0 hover:bg-hover" onClick={() => setPick(r.slug)}>
                      <td className="px-3 py-1.5 font-medium">{r.name}</td>
                      <td className="px-3 py-1.5 text-right tabular-nums">{fmtInt(r.visitors)}</td>
                      <td className="px-3 py-1.5 text-right tabular-nums">{fmtInt(r.clicked)}</td>
                      <td className="px-3 py-1.5 text-right tabular-nums">{fmtInt(r.step1)}</td>
                      <td className="px-3 py-1.5 text-right tabular-nums">{fmtInt(r.optedIn)}</td>
                      <td className="px-3 py-1.5 text-right tabular-nums">{fmtPct(r.optedIn, r.visitors)}</td>
                      <td className="px-3 py-1.5 text-right tabular-nums">{fmtInt(r.opened)}</td>
                      <td className="px-3 py-1.5 text-right tabular-nums">{fmtInt(r.auditLink)}</td>
                      <td className="px-3 py-1.5 text-right tabular-nums">{fmtInt(r.auditApplied)}</td>
                    </tr>
                  ))}</tbody>
                </table>
              </div>
            </Card>

            {chosen && (
              <div className="grid gap-4 xl:grid-cols-2">
                <Card title={`${chosen.name} · last ${days} days`} actions={
                  <Select value={chosen.slug} onChange={(e) => setPick(e.target.value)} className="h-7 w-56 text-xs">
                    {rows.map((r) => <option key={r.slug} value={r.slug}>{r.name}</option>)}
                  </Select>
                }>
                  <FunnelBars steps={steps(chosen).map((s, i, a) => ({ ...s, rate: i === 0 ? null : a[i - 1].value ? s.value / a[i - 1].value : null }))} />
                </Card>
                <Card title="Where they came from (utm_source)" padded={false}>
                  <table className="w-full text-[13px]">
                    <thead className="text-left text-xs text-fg-3"><tr className="border-b border-border-light"><th className="px-3 py-1.5 font-medium">Source</th><th className="px-3 py-1.5 text-right font-medium">Visitors</th><th className="px-3 py-1.5 text-right font-medium">Opted in</th><th className="px-3 py-1.5 text-right font-medium">Rate</th></tr></thead>
                    <tbody>{chosen.sources.map((s) => (
                      <tr key={s.source} className="border-b border-border-light last:border-0"><td className="px-3 py-1.5">{s.source}</td><td className="px-3 py-1.5 text-right tabular-nums">{fmtInt(s.visitors)}</td><td className="px-3 py-1.5 text-right tabular-nums">{fmtInt(s.optedIn)}</td><td className="px-3 py-1.5 text-right tabular-nums">{fmtPct(s.optedIn, s.visitors)}</td></tr>
                    ))}{!chosen.sources.length && <tr><td colSpan={4} className="px-3 py-6 text-center text-xs text-fg-3">No traffic yet.</td></tr>}</tbody>
                  </table>
                </Card>
              </div>
            )}
            <p className="text-xs text-fg-4">Visitors are distinct browser sessions (bots and link previews are filtered out). Everything after “Unlocked” counts people, not clicks. Unlocking means they gave email and phone to get their plan. To see who opted in, open People and filter by the <code>funnel-lead</code> tag.</p>
          </div>
        )}
      </PageBody>
    </Page>
  );
}
