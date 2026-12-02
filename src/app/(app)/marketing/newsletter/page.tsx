import Link from "next/link";
import { requireAdmin } from "@/lib/auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { rangeFrom } from "@/lib/marketing";
import { newsletterData, FUNNEL_APP } from "@/lib/funnel-data";
import { Page, PageBody } from "@/components/ui/page";
import { Card, Stat } from "@/components/ui/misc";
import { MarketingHeader } from "@/components/marketing/header";
import { ExternalLink } from "lucide-react";

// Formatters live here (not imported from the client header file): this is a server component.
const fmtInt = (v: number) => v.toLocaleString("en-CA");
const fmtPct = (num: number, den: number) => (den ? `${((num / den) * 100).toFixed(1)}%` : "—");

export const metadata = { title: "Marketing · Newsletter" };
export const dynamic = "force-dynamic";

export default async function NewsletterPage({ searchParams }: { searchParams: Promise<{ days?: string }> }) {
  await requireAdmin();
  const { days, from, to } = rangeFrom(Number((await searchParams).days));
  const d = await newsletterData(createAdminClient(), `${from}T00:00:00`, `${to}T23:59:59.999`);
  const subs = d.stages.reduce((s, x) => s + x.subscribers, 0) + d.noStage;
  return (
    <Page>
      <MarketingHeader days={days} title="Newsletter" actions={
        <a href={`${FUNNEL_APP}/admin/newsletter`} target="_blank" rel="noreferrer" className="inline-flex h-7 items-center gap-1 rounded-md border border-border px-2 text-xs text-fg-2 hover:bg-hover">Write or edit emails <ExternalLink className="size-3" /></a>
      } />
      <PageBody>
        <div className="space-y-4 p-3">
          <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
            <Stat label="Subscribers" value={fmtInt(subs)} sub={d.noStage ? `${d.noStage} without a stage` : "all have a stage"} />
            <Stat label={`Sent · ${days} days`} value={fmtInt(d.sent)} />
            <Stat label="Opens" value={fmtInt(d.opens)} sub={d.sent ? `${fmtPct(d.opens, d.sent)} of sent` : undefined} />
            <Stat label="Button clicks" value={fmtInt(d.clicks)} sub={d.sent ? `${fmtPct(d.clicks, d.sent)} of sent` : undefined} />
            <Stat label="Unsubscribed" value={fmtInt(d.unsubscribed)} sub={`last ${days} days`} />
          </div>

          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
            {d.stages.map((s) => (
              <Card key={s.id} title={`Stage ${s.stage}: ${s.name}`} actions={<span className="text-xs text-fg-3">{s.revenue}</span>}>
                <div className="text-2xl font-semibold tabular-nums">{fmtInt(s.subscribers)} <span className="text-xs font-normal text-fg-3">subscribers</span></div>
                <p className="mt-1 text-xs text-fg-3">{s.selfPicked} picked their stage · {s.written} written · {s.live} live</p>
                {s.subscribers > 0 && s.live === 0 && <p className="mt-1 text-xs text-danger">Subscribers but no live emails. Nothing will send.</p>}
                {s.outOfIssues > 0 && <p className="mt-1 text-xs text-danger">{s.outOfIssues} subscriber(s) have received every live email. Write more.</p>}
              </Card>
            ))}
          </div>

          {d.stages.map((s) => {
            const list = d.issues.filter((i) => i.phase === s.id);
            if (!list.length) return null;
            return (
              <Card key={s.id} title={`Stage ${s.stage}: ${s.name} emails`} padded={false}>
                <table className="w-full text-[13px]">
                  <thead className="text-left text-xs text-fg-3"><tr className="border-b border-border-light">
                    <th className="px-3 py-1.5 font-medium">#</th><th className="px-3 py-1.5 font-medium">Subject</th><th className="px-3 py-1.5 font-medium">Status</th>
                    <th className="px-3 py-1.5 text-right font-medium">Sent</th><th className="px-3 py-1.5 text-right font-medium">Opened</th><th className="px-3 py-1.5 text-right font-medium">Button clicks</th><th className="px-3 py-1.5 text-right font-medium">Click rate</th>
                  </tr></thead>
                  <tbody>{list.map((i) => (
                    <tr key={i.id} className="border-b border-border-light last:border-0">
                      <td className="px-3 py-1.5 tabular-nums">{i.position}</td>
                      <td className="px-3 py-1.5"><a className="hover:underline" href={`${FUNNEL_APP}/admin/newsletter/${i.id}`} target="_blank" rel="noreferrer">{i.subject}</a></td>
                      <td className="px-3 py-1.5"><span className={i.status === "live" ? "text-success" : "text-fg-3"}>{i.status}</span></td>
                      <td className="px-3 py-1.5 text-right tabular-nums">{fmtInt(i.sent)}</td>
                      <td className="px-3 py-1.5 text-right tabular-nums">{fmtInt(i.opened)}</td>
                      <td className="px-3 py-1.5 text-right tabular-nums">{fmtInt(i.clicks)}</td>
                      <td className="px-3 py-1.5 text-right tabular-nums">{fmtPct(i.clicks, i.sent)}</td>
                    </tr>
                  ))}</tbody>
                </table>
              </Card>
            );
          })}

          <p className="text-xs text-fg-4">
            Each subscriber gets one email a week from their stage, starting 15 days after they opt in. Emails are written and scheduled in the funnel app. Subscribers also appear in <Link className="underline" href="/contacts">People</Link> with a <code>phase-…</code> tag. Opens appear once Resend open tracking is verified.
          </p>
        </div>
      </PageBody>
    </Page>
  );
}
