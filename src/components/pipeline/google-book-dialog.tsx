"use client";
import { useState } from "react";
import { toast } from "sonner";
import { CalendarCheck, ExternalLink } from "lucide-react";
import { Dialog } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Checkbox, Field, Input, Select, Textarea } from "@/components/ui/input";
import { bookGoogleMeetingAction, closeWarmAction } from "@/lib/actions/pipeline";

export interface BookLead { id: string; name: string; email: string | null; phone: string | null; company: string | null }

const pad = (n: number) => String(n).padStart(2, "0");
/** Next weekday at 10:00, local time. */
function defaultSlot() {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  while (d.getDay() === 0 || d.getDay() === 6) d.setDate(d.getDate() + 1);
  return { date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`, time: "10:00" };
}

/**
 * Book a meeting straight into Google Calendar: creates the event (optionally inviting the lead and adding a
 * Meet link), moves the lead to Booked, saves the appointment time and clears their follow-up reminder.
 */
export function GoogleBookDialog({ lead, dealId, notes, onClose, onBooked }: {
  lead: BookLead; dealId?: string | null; notes?: string | null; onClose: () => void; onBooked: (when: string) => void;
}) {
  const slot = defaultSlot();
  const [date, setDate] = useState(slot.date);
  const [time, setTime] = useState(slot.time);
  const [duration, setDuration] = useState("30");
  const [title, setTitle] = useState(`Ravenshaw AI × ${lead.company || lead.name}`);
  const [note, setNote] = useState(notes ?? "");
  const [invite, setInvite] = useState(!!lead.email);
  const [meet, setMeet] = useState(true);
  const [saving, setSaving] = useState(false);
  const [done, setDone] = useState<{ when: string; link: string | null; invited: boolean } | null>(null);

  const book = async () => {
    const start = new Date(`${date}T${time}`);
    if (isNaN(+start)) return toast.error("Pick a date and time");
    setSaving(true);
    const r = await bookGoogleMeetingAction({ contactId: lead.id, dealId, startAt: start.toISOString(), durationMin: Number(duration), title, notes: note, invite, meet });
    setSaving(false);
    if (!r.ok) return toast.error(r.error);
    const when = start.toLocaleString("en-CA", { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
    setDone({ when, link: r.data.htmlLink, invited: r.data.invited });
    toast.success(`Booked ${lead.name} · ${when}`);
    onBooked(when);
  };

  const alreadyBooked = async () => {
    if (!dealId) return;
    setSaving(true);
    const r = await closeWarmAction(dealId, "booked");
    setSaving(false);
    if (!r.ok) return toast.error(r.error);
    toast.success("Moved to Booked");
    onBooked("");
    onClose();
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={`Book ${lead.name}`}
      description="Adds it to your Google Calendar and moves them to Booked."
      footer={done ? <Button size="sm" variant="primary" onClick={onClose}>Done</Button> : <>
        {dealId && <Button size="sm" variant="ghost" className="mr-auto" disabled={saving} onClick={alreadyBooked} title="Already on your calendar: just move them to Booked">Already booked</Button>}
        <Button size="sm" variant="ghost" onClick={onClose}>Cancel</Button>
        <Button size="sm" variant="primary" icon={CalendarCheck} loading={saving} onClick={book}>Book meeting</Button>
      </>}>
      {done ? (
        <div className="flex flex-col items-center gap-2 py-8 text-center">
          <CalendarCheck className="size-8 text-success" />
          <div className="text-sm font-semibold">Booked for {done.when}</div>
          <p className="max-w-sm text-xs text-fg-3">
            It&apos;s in your Google Calendar and the deal is at Booked.{done.invited ? " They got a calendar invite." : ""}
          </p>
          {done.link && <a href={done.link} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs font-medium text-accent hover:underline">Open in Google Calendar <ExternalLink className="size-3" /></a>}
        </div>
      ) : (
        <div className="space-y-3">
          <div className="grid grid-cols-[1fr_auto_auto] gap-2">
            <Field label="Date"><Input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
            <Field label="Time"><Input type="time" step={900} value={time} onChange={(e) => setTime(e.target.value)} /></Field>
            <Field label="Length">
              <Select value={duration} onChange={(e) => setDuration(e.target.value)}>
                {["15", "30", "45", "60", "90"].map((m) => <option key={m} value={m}>{m} min</option>)}
              </Select>
            </Field>
          </div>
          <Field label="Title"><Input value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
          <Field label="Notes" hint="Goes in the event description with their phone and email.">
            <Textarea rows={3} value={note} onChange={(e) => setNote(e.target.value)} />
          </Field>
          <label className="flex items-center gap-2 text-[13px]">
            <Checkbox checked={invite} disabled={!lead.email} onChange={(e) => setInvite(e.target.checked)} />
            {lead.email ? <>Send {lead.email} a calendar invite</> : <span className="text-fg-3">No email on file, so no invite</span>}
          </label>
          <label className="flex items-center gap-2 text-[13px]">
            <Checkbox checked={meet} onChange={(e) => setMeet(e.target.checked)} /> Add a Google Meet link
          </label>
        </div>
      )}
    </Dialog>
  );
}
