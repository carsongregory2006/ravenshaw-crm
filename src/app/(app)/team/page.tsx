import Link from "next/link";
import { Activity, Phone, PhoneCall, CalendarCheck, Clock, Users, Radio } from "lucide-react";
import { requireStaff } from "@/lib/auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { teamStats, TEAM_RANGES, type TeamRange } from "@/lib/team-stats";
import { fmtSecs } from "@/lib/dialer/stats";
import { dispositionLabel } from "@/lib/dispositions";
import { Page, PageBody, PageHeader } from "@/components/ui/page";
import { Card, EmptyState } from "@/components/ui/misc";
import { Avatar } from "@/components/ui/avatar";
import { Tag } from "@/components/ui/badge";
import { Time } from "@/components/ui/time";
import { cn, pct } from "@/lib/utils";
import { AutoRefresh } from "./auto-refresh";

export const metadata = { title: "Team" };
export const dynamic = "force-dynamic";

export default async function TeamPage({ searchParams }: { searchParams: Promise<{ range?: string }> }) {
  await requireStaff();
  const sp = await searchParams;
  const range: TeamRange = sp.range && sp.range in TEAM_RANGES ? (sp.range as TeamRange) : "today";
  const { members, recent, totals } = await teamStats(createAdminClient(), range);
  const liveCount = members.filter((m) => m.live).length;

  return (
    <Page>
      <PageHeader icon={Users} title="Team" actions={<AutoRefresh seconds={60} />}>
        <div className="ml-2 flex items-center gap-0.5">
          {(Object.keys(TEAM_RANGES) as TeamRange[]).map((k) => (
            <Link key={k} href={k === "today" ? "/team" : `/team?range=${k}`}
              className={cn("h-6 rounded-md px-2 text-xs leading-6", range === k ? "bg-active font-medium text-fg" : "text-fg-3 hover:bg-hover")}>{TEAM_RANGES[k]}</Link>
          ))}
        </div>
      </PageHeader>
      <PageBody className="space-y-4 p-4">
        <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
          <Stat icon={Radio} label="Dialing now" value={String(liveCount)} accent={liveCount > 0} />
          <Stat icon={Phone} label="Dials" value={totals.dials.toLocaleString()} />
          <Stat icon={PhoneCall} label="Connects" value={totals.connects.toLocaleString()} sub={totals.connectRate != null ? `${pct(totals.connectRate)} connect rate` : undefined} />
          <Stat icon={Activity} label="Conversations" value={totals.conversations.toLocaleString()} sub="30s or longer" />
          <Stat icon={CalendarCheck} label="Interested / booked" value={totals.appointments.toLocaleString()} />
        </div>

        {!members.length ? (
          <Card><EmptyState icon={Users} title="No one on the team yet" description="Invite a setter in Settings → Team, then assign them a lead list on the Power Dialer." /></Card>
        ) : (
          <Card title="By person" padded={false}>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[860px] text-[13px]">
                <thead className="text-left text-xs text-fg-3">
                  <tr className="border-b border-border-light">
                    <th className="px-3 py-2 font-medium">Person</th>
                    <th className="px-3 py-2 text-right font-medium">Dials</th>
                    <th className="px-3 py-2 text-right font-medium">Connects</th>
                    <th className="px-3 py-2 text-right font-medium">Convos</th>
                    <th className="px-3 py-2 text-right font-medium">Booked</th>
                    <th className="px-3 py-2 text-right font-medium">Talk time</th>
                    <th className="px-3 py-2 text-right font-medium">Dial time</th>
                    <th className="px-3 py-2 text-right font-medium">Dials/hr</th>
                    <th className="px-3 py-2 font-medium">Assigned lists</th>
                    <th className="px-3 py-2 font-medium">Last call</th>
                  </tr>
                </thead>
                <tbody>
                  {members.map((m) => (
                    <tr key={m.id} className="border-b border-border-light align-top last:border-0">
                      <td className="px-3 py-2">
                        <div className="flex items-center gap-2">
                          <Avatar name={m.name} src={m.avatar_url} size={22} />
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 font-medium">
                              {m.name}
                              {m.live && <Tag color="green">● Live{m.live.progress ? ` · ${m.live.progress}` : ""}</Tag>}
                            </div>
                            <div className="text-xs text-fg-3">{m.role === "sales_rep" ? "Setter / rep" : m.role === "admin" ? "Admin" : "Ops"}</div>
                          </div>
                        </div>
                      </td>
                      <td className="px-3 py-2 text-right tabular-nums font-medium">{m.stats.dials}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{m.stats.connects}{m.stats.connectRate != null && <span className="text-fg-4"> · {pct(m.stats.connectRate)}</span>}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{m.stats.conversations}</td>
                      <td className={cn("px-3 py-2 text-right tabular-nums", m.stats.appointments > 0 && "font-semibold text-success")}>{m.stats.appointments}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{m.stats.talkSec ? fmtSecs(m.stats.talkSec) : "—"}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{m.dialHours > 0 ? fmtSecs(m.dialHours * 3600) : "—"}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{m.stats.dialsPerHour != null ? Math.round(m.stats.dialsPerHour) : "—"}</td>
                      <td className="px-3 py-2">
                        {m.lists.length ? (
                          <div className="space-y-1">
                            {m.lists.map((l) => {
                              const done = l.total ? Math.round(((l.total - l.pending) / l.total) * 100) : 0;
                              return (
                                <div key={l.id} className="w-44">
                                  <div className="flex text-xs"><span className="truncate">{l.name}</span><span className="ml-auto pl-2 text-fg-3 tabular-nums">{l.pending} left</span></div>
                                  <div className="mt-0.5 h-1 overflow-hidden rounded-full bg-bg-2"><div className="h-full rounded-full bg-accent" style={{ width: `${done}%` }} /></div>
                                </div>
                              );
                            })}
                          </div>
                        ) : <span className="text-xs text-fg-4">None</span>}
                      </td>
                      <td className="px-3 py-2 text-xs text-fg-3">{m.lastCallAt ? <Time value={m.lastCallAt} /> : "Never"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        )}

        <Card title="Latest calls" padded={false}>
          {!recent.length ? <p className="px-3 py-6 text-center text-[13px] text-fg-3">No calls {range === "today" ? "yet today" : "in this period"}.</p> : (
            <ul>
              {recent.map((c) => (
                <li key={c.id} className="flex items-center gap-3 border-b border-border-light px-3 py-2 text-[13px] last:border-0">
                  <span className="w-28 shrink-0 text-xs text-fg-3"><Time value={c.at} /></span>
                  <span className="w-32 shrink-0 truncate font-medium">{c.rep}</span>
                  {c.contactId ? <Link href={`/contacts/${c.contactId}`} className="min-w-0 flex-1 truncate hover:underline">{c.lead}</Link> : <span className="min-w-0 flex-1 truncate">{c.lead}</span>}
                  <span className="shrink-0">{c.disposition ? <Tag color={c.disposition === "interested" || c.disposition === "booked" ? "green" : c.disposition === "not_interested" || c.disposition === "bad_number" ? "red" : "gray"}>{dispositionLabel(c.disposition)}</Tag> : <span className="text-xs text-fg-4">{c.connected ? "Connected" : "No outcome"}</span>}</span>
                  <span className="w-16 shrink-0 text-right text-xs tabular-nums text-fg-3">{c.durationSec ? fmtSecs(c.durationSec) : "—"}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <p className="flex items-center gap-1 text-xs text-fg-4"><Clock className="size-3" /> Days follow Montreal time. Refreshes every minute.</p>
      </PageBody>
    </Page>
  );
}

function Stat({ icon: Icon, label, value, sub, accent }: { icon: typeof Phone; label: string; value: string; sub?: string; accent?: boolean }) {
  return (
    <div className="rounded-lg border border-border p-3">
      <div className="flex items-center gap-1.5 text-xs text-fg-3"><Icon className={cn("size-3.5", accent && "text-success")} />{label}</div>
      <div className={cn("mt-1 text-2xl font-semibold tabular-nums", accent && "text-success")}>{value}</div>
      {sub && <div className="text-[11px] text-fg-4">{sub}</div>}
    </div>
  );
}
