"use client";
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { format } from "date-fns";
import { BellRing, CalendarCheck, CheckCircle2, Flame, Globe, MessageSquare, Phone, Search, Send, X } from "lucide-react";
import { moveDealStage } from "@/lib/actions/crm";
import { leadLinks, shortUrl } from "@/lib/lead-links";
import { Page, PageBody, PageHeader } from "@/components/ui/page";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, Input, Select, Textarea } from "@/components/ui/input";
import { EmptyState } from "@/components/ui/misc";
import { PromptDialog } from "@/components/records/dialogs";
import { useDialer } from "@/components/comms/dialer";
import { GoogleBookDialog } from "@/components/pipeline/google-book-dialog";
import { closeWarmAction, logFollowUpAction, sendFollowUpTemplateAction, type FollowUpRow, type Inputs } from "@/lib/actions/pipeline";
import { endOfTodayToronto, followUpIn, nextFollowUpAt } from "@/lib/warm-cadence";
import { cn, contactLabel, fmtPhone, timeAgo } from "@/lib/utils";
import type { Template } from "@/lib/types";

const toLocal = (d: Date | string | null) => (d ? format(new Date(d), "yyyy-MM-dd'T'HH:mm") : "");
const fromLocal = (v: string) => (v ? new Date(v).toISOString() : null);

function dueLabel(iso: string) {
  const d = new Date(iso);
  const days = Math.round((new Date(d).setHours(0, 0, 0, 0) - new Date().setHours(0, 0, 0, 0)) / 86400000);
  if (days < 0) return `${-days}d overdue`;
  if (days === 0) return `Today ${format(d, "h:mm a")}`;
  if (days === 1) return `Tomorrow ${format(d, "h:mm a")}`;
  return format(d, "EEE MMM d");
}

type Section = { id: string; key: string; name: string };

export function FollowUpsView({ rows: allRows, today, week, templates, sections }: { rows: FollowUpRow[]; today: Inputs; week: Inputs; templates: Template[]; sections: Section[] }) {
  const router = useRouter();
  const [section, setSection] = React.useState<string>("all");
  const rows = section === "all" ? allRows : allRows.filter((r) => r.stage_id === section);
  const move = async (r: FollowUpRow, stageId: string) => {
    const res = await moveDealStage(r.id, stageId);
    if (!res.ok) return toast.error(res.error);
    toast.success(`Moved to ${sections.find((s) => s.id === stageId)?.name ?? "section"}`);
    router.refresh();
  };
  const [logging, setLogging] = React.useState<{ row: FollowUpRow; channel: "call" | "text" | "email" | "other" } | null>(null);
  const [losing, setLosing] = React.useState<FollowUpRow | null>(null);
  const [booking, setBooking] = React.useState<FollowUpRow | null>(null);

  const eod = endOfTodayToronto().getTime();
  const startToday = new Date().setHours(0, 0, 0, 0);
  const by = (r: FollowUpRow) => (r.next?.due_at ? new Date(r.next.due_at).getTime() : Infinity);
  const sorted = [...rows].sort((a, b) => by(a) - by(b));
  const groups = [
    { key: "overdue", title: "Overdue", rows: sorted.filter((r) => by(r) < startToday) },
    { key: "today", title: "Today", rows: sorted.filter((r) => by(r) >= startToday && by(r) <= eod) },
    { key: "upcoming", title: "Upcoming", rows: sorted.filter((r) => by(r) > eod && by(r) !== Infinity) },
    { key: "none", title: "No follow-up set", rows: sorted.filter((r) => by(r) === Infinity) },
  ];
  const dueNow = groups[0].rows.length + groups[1].rows.length;
  const rate = week.warmAdded ? Math.round((week.booked / week.warmAdded) * 100) : null;

  const close = async (r: FollowUpRow, outcome: "lost", reason?: string) => {
    const res = await closeWarmAction(r.id, outcome, reason);
    if (!res.ok) return toast.error(res.error);
    toast.success("Marked not interested");
    router.refresh();
  };

  return (
    <Page>
      <PageHeader icon={BellRing} title="Follow-ups">
        <span className="text-xs text-fg-3">{allRows.length} warm · <b className={dueNow ? "text-accent" : "text-fg"}>{dueNow} due today</b></span>
      </PageHeader>
      <PageBody>
        <div className="grid grid-cols-2 gap-2 border-b border-border p-3 sm:grid-cols-4 lg:grid-cols-7">
          <Stat label="Dials" t={today.dials} w={week.dials} />
          <Stat label="Conversations" t={today.conversations} w={week.conversations} />
          <Stat label="New warm" t={today.warmAdded} w={week.warmAdded} />
          <Stat label="Follow-ups done" t={today.followUps} w={week.followUps} highlight />
          <Stat label="Messages sent" t={today.messages} w={week.messages} />
          <Stat label="Meetings booked" t={today.booked} w={week.booked} highlight />
          <div className="rounded-lg bg-bg-2 px-3 py-2">
            <div className="text-[11px] text-fg-3">Warm → booked (week)</div>
            <div className="text-lg font-semibold tabular-nums">{rate == null ? "—" : `${rate}%`}</div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1 border-b border-border px-3 py-2">
          {[{ id: "all", name: "All warm" }, ...sections].map((s) => {
            const n = s.id === "all" ? allRows.length : allRows.filter((r) => r.stage_id === s.id).length;
            return (
              <button key={s.id} onClick={() => setSection(s.id)}
                className={cn("h-7 rounded-md px-2.5 text-xs cursor-pointer", section === s.id ? "bg-active font-medium text-fg" : "text-fg-3 hover:bg-hover")}>
                {s.name} <span className="tabular-nums text-fg-4">{n}</span>
              </button>
            );
          })}
          <span className="ml-auto text-[11px] text-fg-4">Move people between sections with the dropdown on each row.</span>
        </div>

        {!rows.length ? (
          section !== "all" ? <p className="p-6 text-center text-xs text-fg-3">Nobody in this section.</p> :
          <EmptyState icon={Flame} title="Nobody warm yet" description="People you write call notes on, or mark Interested / Call back in the dialer, land here with a follow-up reminder." />
        ) : (
          <div className="space-y-5 p-3">
            {groups.filter((g) => g.rows.length).map((g) => (
              <section key={g.key}>
                <h2 className={cn("mb-1.5 text-xs font-semibold uppercase tracking-wide", g.key === "overdue" ? "text-danger" : g.key === "today" ? "text-accent" : "text-fg-3")}>
                  {g.title} <span className="font-normal">({g.rows.length})</span>
                </h2>
                <div className="divide-y divide-border-light rounded-lg border border-border">
                  {g.rows.map((r) => (
                    <Row key={r.id} row={r} group={g.key} templates={templates} sections={sections} onMove={(id) => move(r, id)}
                      onLog={(channel) => setLogging({ row: r, channel })} onBooked={() => setBooking(r)} onLost={() => setLosing(r)} />
                  ))}
                </div>
              </section>
            ))}
          </div>
        )}
      </PageBody>

      {booking && (
        <GoogleBookDialog dealId={booking.id} notes={booking.last_note?.notes ?? booking.notes}
          lead={{ id: booking.contact!.id, name: contactLabel(booking.contact!) || booking.name, email: booking.contact!.email, phone: booking.contact!.phone, company: booking.contact!.company?.name ?? null }}
          onClose={() => { setBooking(null); router.refresh(); }} onBooked={() => router.refresh()} />
      )}
      <LogDialog state={logging} onClose={() => setLogging(null)} onDone={() => { setLogging(null); router.refresh(); }} />
      <PromptDialog open={!!losing} onOpenChange={(o) => !o && setLosing(null)} title="Not interested" label="Why?"
        placeholder="Went with someone else, no budget, stopped replying…" confirmLabel="Mark not interested"
        onSubmit={async (reason) => { if (losing) await close(losing, "lost", reason); setLosing(null); }} />
    </Page>
  );
}

function Stat({ label, t, w, highlight }: { label: string; t: number; w: number; highlight?: boolean }) {
  return (
    <div className={cn("rounded-lg px-3 py-2", highlight ? "bg-accent-soft" : "bg-bg-2")}>
      <div className="text-[11px] text-fg-3">{label}</div>
      <div className="flex items-baseline gap-1.5"><span className="text-lg font-semibold tabular-nums">{t}</span><span className="text-[11px] text-fg-3">today · {w} wk</span></div>
    </div>
  );
}

function Row({ row: r, group, templates, sections, onMove, onLog, onBooked, onLost }: {
  row: FollowUpRow; group: string; templates: Template[]; sections: Section[]; onMove: (stageId: string) => void; onLog: (c: "call" | "text" | "email" | "other") => void; onBooked: () => void; onLost: () => void;
}) {
  const router = useRouter();
  const dialer = useDialer();
  const [tpl, setTpl] = React.useState("");
  const [sending, setSending] = React.useState(false);
  const c = r.contact;
  const person = contactLabel(c) || r.name;
  const links = leadLinks({ website: c?.company?.website, company: c?.company?.name, name: person });
  const usable = templates.filter((t) => (t.channel === "email" ? !!c?.email : !!c?.phone && !c?.sms_opt_out));

  const call = async () => {
    if (!c?.phone) return;
    const ok = await dialer.call({ phone: c.phone, contactId: c.id, name: person }, { stay: true });
    if (ok) onLog("call");
  };
  const send = async () => {
    if (!tpl) return;
    setSending(true);
    const res = await sendFollowUpTemplateAction(r.id, tpl, nextFollowUpAt(r.follow_up_count + 1).toISOString());
    setSending(false);
    if (!res.ok) return toast.error(res.error);
    toast.success(`${res.data.channel === "sms" ? "Text" : "Email"} sent · next follow-up scheduled`);
    setTpl("");
    router.refresh();
  };

  return (
    <div className="flex flex-col gap-2 p-3 lg:flex-row lg:items-start">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
          {c ? <Link href={`/contacts/${c.id}`} target="_blank" className="font-medium hover:underline" title="Open their profile">{person}</Link> : <span className="font-medium">{person}</span>}
          {c?.company?.name && <span className="text-xs text-fg-2">{c.company.name}</span>}
          {links.website && <a href={links.website} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 text-xs text-accent hover:underline"><Globe className="size-3" />{shortUrl(links.website).slice(0, 30)}</a>}
          {links.google && <a href={links.google} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 text-xs text-accent hover:underline"><Search className="size-3" />Google</a>}
          {r.next?.due_at && <span className={cn("rounded px-1.5 py-0.5 text-[11px] font-medium", group === "overdue" ? "bg-danger/10 text-danger" : group === "today" ? "bg-accent-soft text-accent" : "bg-bg-2 text-fg-2")}>{dueLabel(r.next.due_at)}</span>}
          <span className="text-[11px] text-fg-3">{r.follow_up_count} follow-up{r.follow_up_count === 1 ? "" : "s"}{r.last_touch_at ? ` · last ${timeAgo(r.last_touch_at)}` : r.warm_at ? ` · warm ${timeAgo(r.warm_at)}` : ""}</span>
        </div>
        {c?.phone && <div className="mt-0.5 text-xs text-fg-2">{fmtPhone(c.phone)}{c.email ? ` · ${c.email}` : ""}</div>}
        {(r.next?.description || r.last_note || r.notes) && (
          <p className="mt-1 line-clamp-2 text-[13px] text-fg-2">
            <MessageSquare className="mr-1 inline size-3 text-fg-3" />{r.next?.description || r.last_note?.notes || r.notes}
          </p>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <Select aria-label="Section" value={r.stage_id} onChange={(e) => onMove(e.target.value)} className="h-7 w-auto text-xs" title="Which warm section they're in">
          {sections.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </Select>
        <Button size="sm" icon={Phone} disabled={!c?.phone} onClick={call}>Call</Button>
        <div className="flex items-center gap-1">
          <Select value={tpl} onChange={(e) => setTpl(e.target.value)} className="h-7 w-40 text-xs">
            <option value="">Text / email template…</option>
            {usable.map((t) => <option key={t.id} value={t.id}>{t.channel === "sms" ? "SMS" : "Email"} · {t.name}</option>)}
          </Select>
          <Button size="sm" icon={Send} disabled={!tpl} loading={sending} onClick={send} aria-label="Send template" />
        </div>
        <Button size="sm" variant="primary" icon={CheckCircle2} onClick={() => onLog("other")}>Log follow-up</Button>
        <Button size="sm" variant="ghost" icon={CalendarCheck} onClick={onBooked} disabled={!r.contact} title="Book a meeting in Google Calendar">Book</Button>
        <Button size="sm" variant="ghost" icon={X} onClick={onLost} title="Not interested">No</Button>
      </div>
    </div>
  );
}

function LogDialog({ state, onClose, onDone }: { state: { row: FollowUpRow; channel: "call" | "text" | "email" | "other" } | null; onClose: () => void; onDone: () => void }) {
  const [channel, setChannel] = React.useState<"call" | "text" | "email" | "other">("call");
  const [note, setNote] = React.useState("");
  const [next, setNext] = React.useState("");
  const [saving, setSaving] = React.useState(false);
  React.useEffect(() => {
    if (!state) return;
    setChannel(state.channel === "other" ? "call" : state.channel);
    setNote("");
    setNext(toLocal(nextFollowUpAt(state.row.follow_up_count + 1)));
  }, [state]);
  if (!state) return null;
  const person = contactLabel(state.row.contact) || state.row.name;
  const save = async () => {
    setSaving(true);
    const r = await logFollowUpAction(state.row.id, { channel, note, nextAt: fromLocal(next) });
    setSaving(false);
    if (!r.ok) return toast.error(r.error);
    toast.success(next ? `Logged · next follow-up ${dueLabel(fromLocal(next)!)}` : "Logged · no next follow-up");
    onDone();
  };
  const quick = (days: number) => setNext(toLocal(followUpIn(days)));
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={`Follow-up with ${person}`} size="sm"
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={saving} onClick={save}>Save</Button></>}>
      <div className="space-y-3">
        <div className="flex gap-1">
          {(["call", "text", "email", "other"] as const).map((ch) => (
            <Button key={ch} size="sm" variant={channel === ch ? "tertiary" : "ghost"} onClick={() => setChannel(ch)}>{{ call: "Called", text: "Texted", email: "Emailed", other: "Other" }[ch]}</Button>
          ))}
        </div>
        <Field label="What happened?"><Textarea autoFocus className="min-h-20" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Left a voicemail, asked for pricing, wants to talk next week…" /></Field>
        <Field label="Next follow-up" hint="Suggested from your cadence: next day, +2, +4, +7 days, then weekly.">
          <Input type="datetime-local" value={next} onChange={(e) => setNext(e.target.value)} />
        </Field>
        <div className="flex flex-wrap gap-1">
          <Button size="xs" variant="ghost" onClick={() => quick(1)}>+1 day</Button>
          <Button size="xs" variant="ghost" onClick={() => quick(3)}>+3 days</Button>
          <Button size="xs" variant="ghost" onClick={() => quick(7)}>+1 week</Button>
          <Button size="xs" variant="ghost" onClick={() => quick(14)}>+2 weeks</Button>
          <Button size="xs" variant="ghost" onClick={() => setNext("")}>No next follow-up</Button>
        </div>
      </div>
    </Dialog>
  );
}
