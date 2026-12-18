"use client";
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { format } from "date-fns";
import {
  DndContext, DragOverlay, PointerSensor, useDraggable, useDroppable, useSensor, useSensors, type DragEndEvent, type DragStartEvent,
} from "@dnd-kit/core";
import { ArrowRight, BellRing, CalendarClock, Globe, KanbanSquare, Phone, Plus, Search, StickyNote, UserRound, X } from "lucide-react";
import { leadLinks, shortUrl } from "@/lib/lead-links";
import { Page, PageHeader } from "@/components/ui/page";
import { Button } from "@/components/ui/button";
import { Tag } from "@/components/ui/badge";
import { Dialog } from "@/components/ui/dialog";
import { Field, Input, Select, Textarea } from "@/components/ui/input";
import { ContactPicker } from "@/components/records/pickers";
import { PromptDialog } from "@/components/records/dialogs";
import { moveDealStage } from "@/lib/actions/crm";
import { addToPipeline, updatePipelineCard } from "@/lib/actions/pipeline";
import { cn, contactLabel, fmtPhone, money } from "@/lib/utils";
import type { PipelineStage } from "@/lib/types";

export interface PipelineCard {
  id: string; name: string; stage_id: string; appointment_at: string | null; notes: string | null;
  amount_one_time: number; amount_recurring: number; updated_at: string; created_at: string;
  follow_up_count?: number; next_follow_up?: string | null;
  contact: { id: string; first_name: string | null; last_name: string | null; email: string | null; phone: string | null;
    custom_fields?: Record<string, unknown> | null; company?: { name: string; website: string | null } | null } | null;
}

const DOT: Record<string, string> = {
  gray: "bg-[#999]", blue: "bg-[#1961ed]", sky: "bg-[#0e9ad6]", purple: "bg-[#7b49e8]", orange: "bg-[#e5701e]",
  yellow: "bg-[#e2b100]", green: "bg-[#29a383]", red: "bg-[#e5484d]", pink: "bg-[#d6409f]", turquoise: "bg-[#12a594]",
};

/** ISO → value for <input type="datetime-local"> (local time), and back. */
const toLocal = (iso: string | null) => (iso ? format(new Date(iso), "yyyy-MM-dd'T'HH:mm") : "");
const fromLocal = (v: string) => (v ? new Date(v).toISOString() : null);

function apptLabel(iso: string) {
  const d = new Date(iso);
  const days = Math.round((new Date(d).setHours(0, 0, 0, 0) - new Date().setHours(0, 0, 0, 0)) / 86400000);
  const day = days === 0 ? "Today" : days === 1 ? "Tomorrow" : days === -1 ? "Yesterday" : format(d, "EEE MMM d");
  return { text: `${day} · ${format(d, "h:mm a")}`, past: d.getTime() < Date.now(), soon: days >= 0 && days <= 1 };
}

export function PipelineView({ cards: initial, stages }: { cards: PipelineCard[]; stages: PipelineStage[] }) {
  const router = useRouter();
  const [cards, setCards] = React.useState(initial);
  React.useEffect(() => setCards(initial), [initial]);
  const [q, setQ] = React.useState("");
  const [showClosed, setShowClosed] = React.useState(false);
  const [adding, setAdding] = React.useState<string | null>(null); // stage id
  const [editing, setEditing] = React.useState<PipelineCard | null>(null);
  const [lostPending, setLostPending] = React.useState<string | null>(null);
  const [dragging, setDragging] = React.useState<PipelineCard | null>(null);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }));

  const open = stages.filter((s) => !s.is_won && !s.is_lost);
  const won = stages.find((s) => s.is_won);
  const lost = stages.find((s) => s.is_lost);
  // New / Contacted only show when someone is in them, so the board starts at Warm.
  const visible = (showClosed ? stages : open).filter((s) => !["new", "contacted"].includes(s.key) || cards.some((c) => c.stage_id === s.id));
  const defaultStage = stages.find((s) => s.key === "booked")?.id ?? open[0]?.id ?? stages[0]?.id;
  const nextStage = (stageId: string) => {
    const i = open.findIndex((s) => s.id === stageId);
    return i < 0 ? null : open[i + 1] ?? won ?? null;
  };

  const n = q.trim().toLowerCase();
  const filtered = cards.filter((c) => !n || [c.name, contactLabel(c.contact), c.contact?.phone, c.contact?.email].some((v) => v?.toLowerCase().includes(n)));

  const move = async (id: string, stageId: string, lostReason?: string) => {
    const prev = cards;
    setCards((cs) => cs.map((c) => (c.id === id ? { ...c, stage_id: stageId } : c)));
    const r = await moveDealStage(id, stageId, lostReason);
    if (!r.ok) { setCards(prev); toast.error(r.error); return; }
    toast.success(`Moved to ${stages.find((s) => s.id === stageId)?.name}`);
    router.refresh();
  };
  const requestMove = (id: string, stageId: string) => {
    if (stages.find((s) => s.id === stageId)?.is_lost) setLostPending(id);
    else move(id, stageId);
  };
  const onDragEnd = (e: DragEndEvent) => {
    setDragging(null);
    const card = cards.find((c) => c.id === e.active.id);
    const stageId = e.over ? String(e.over.id) : null;
    if (card && stageId && card.stage_id !== stageId) requestMove(card.id, stageId);
  };

  const closedCount = cards.filter((c) => c.stage_id === won?.id || c.stage_id === lost?.id).length;
  const activeCount = cards.length - closedCount;

  return (
    <Page>
      <PageHeader icon={KanbanSquare} title="Pipeline" actions={<>
        <Button size="sm" variant={showClosed ? "tertiary" : "ghost"} onClick={() => setShowClosed((v) => !v)}>
          {showClosed ? "Hide" : "Show"} won / lost ({closedCount})
        </Button>
        <Button size="sm" variant="primary" icon={Plus} onClick={() => setAdding(defaultStage)}>Add person</Button>
      </>}>
        <span className="text-xs text-fg-3">{activeCount} active</span>
      </PageHeader>
      <div className="flex items-center gap-1.5 border-b border-border px-3 py-1.5">
        <div className="relative">
          <Search className="absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-fg-3" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name, phone, email…" className="h-6 w-64 rounded-md bg-transparent pl-7 pr-2 text-xs outline-none placeholder:text-fg-4 hover:bg-hover focus:bg-hover" />
        </div>
        <span className="ml-auto hidden text-xs text-fg-3 md:block">Drag a card or press <ArrowRight className="inline size-3" /> to move someone to the next step.</span>
      </div>

      <DndContext id="pipeline-board" sensors={sensors} onDragStart={(e: DragStartEvent) => setDragging(cards.find((c) => c.id === e.active.id) ?? null)} onDragEnd={onDragEnd} onDragCancel={() => setDragging(null)}>
        <div className="flex min-h-0 flex-1 select-none gap-2 overflow-x-auto p-3">
          {visible.map((s) => {
            const items = filtered.filter((c) => c.stage_id === s.id);
            return (
              <Column key={s.id} stage={s} count={items.length} onAdd={s.is_lost ? undefined : () => setAdding(s.id)}>
                {items.map((c) => {
                  const next = nextStage(c.stage_id);
                  return <Card key={c.id} card={c} next={next} onNext={next ? () => move(c.id, next.id) : undefined} onOpen={() => setEditing(c)} />;
                })}
                {!items.length && <p className="px-2 py-3 text-center text-xs text-fg-4">Nobody here</p>}
              </Column>
            );
          })}
        </div>
        <DragOverlay>{dragging && <CardBody card={dragging} overlay />}</DragOverlay>
      </DndContext>

      <AddDialog stageId={adding} stages={stages} onClose={() => setAdding(null)} onAdded={() => router.refresh()} />
      <EditDialog card={editing} stages={stages} onClose={() => setEditing(null)}
        onMove={(stageId) => { if (editing) { requestMove(editing.id, stageId); setEditing(null); } }}
        onSaved={() => { setEditing(null); router.refresh(); }} />
      <PromptDialog open={!!lostPending} onOpenChange={(o) => !o && setLostPending(null)} title="Mark as lost" label="Why?"
        placeholder="Didn't show, not a fit, went elsewhere, no budget…" confirmLabel="Mark lost"
        onSubmit={async (reason) => { if (lostPending && lost) await move(lostPending, lost.id, reason || "Not specified"); setLostPending(null); }} />
    </Page>
  );
}

function Column({ stage, count, onAdd, children }: { stage: PipelineStage; count: number; onAdd?: () => void; children: React.ReactNode }) {
  const { setNodeRef, isOver } = useDroppable({ id: stage.id });
  return (
    <div className="flex w-[260px] shrink-0 flex-col">
      <div className="mb-1.5 flex h-8 items-center gap-1.5 px-1">
        <span className={cn("size-2 rounded-full", DOT[stage.color] ?? "bg-fg-3")} />
        <span className="text-[13px] font-medium">{stage.name}</span>
        <span className="text-xs text-fg-3">{count}</span>
        {onAdd && <button onClick={onAdd} aria-label={`Add person to ${stage.name}`} className="ml-auto cursor-pointer rounded-sm p-0.5 text-fg-3 hover:bg-hover hover:text-fg"><Plus className="size-3.5" /></button>}
      </div>
      <div ref={setNodeRef} className={cn("flex min-h-24 flex-1 flex-col gap-1.5 overflow-y-auto rounded-lg p-1 transition-colors", isOver ? "bg-accent-soft" : "bg-bg-2")}>
        {children}
      </div>
    </div>
  );
}

function Card({ card, next, onNext, onOpen }: { card: PipelineCard; next: PipelineStage | null; onNext?: () => void; onOpen: () => void }) {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({ id: card.id });
  return (
    <div ref={setNodeRef} {...attributes} {...listeners} className={cn("touch-none", isDragging && "opacity-30")}>
      <CardBody card={card} next={next} onNext={onNext} onOpen={onOpen} />
    </div>
  );
}

function CardBody({ card: c, next, onNext, onOpen, overlay }: { card: PipelineCard; next?: PipelineStage | null; onNext?: () => void; onOpen?: () => void; overlay?: boolean }) {
  const person = contactLabel(c.contact) || c.name;
  const suffix = ` — ${person}`;
  const business = c.name === person ? null : c.name.endsWith(suffix) ? c.name.slice(0, -suffix.length) : c.name;
  const appt = c.appointment_at ? apptLabel(c.appointment_at) : null;
  return (
    <div onClick={() => !overlay && onOpen?.()}
      className={cn("group cursor-pointer rounded-md border border-border bg-bg p-2.5 text-[13px] shadow-sm hover:border-border-strong", overlay && "rotate-2 shadow-lg")}>
      <div className="flex items-start gap-1.5">
        <div className="min-w-0 flex-1">
          {c.contact
            ? <Link href={`/contacts/${c.contact.id}`} target="_blank" onClick={(e) => e.stopPropagation()} onPointerDown={(e) => e.stopPropagation()}
                className="block truncate font-medium hover:text-accent hover:underline" title="Open their profile">{person}</Link>
            : <div className="truncate font-medium">{person}</div>}
          {business && <div className="truncate text-xs text-fg-2">{business}</div>}
        </div>
        {onNext && next && (
          <button onClick={(e) => { e.stopPropagation(); onNext(); }} onPointerDown={(e) => e.stopPropagation()} title={`Move to ${next.name}`}
            className="flex shrink-0 cursor-pointer items-center gap-0.5 rounded-sm border border-border px-1.5 py-0.5 text-[11px] text-fg-2 hover:border-accent hover:text-accent">
            {next.name} <ArrowRight className="size-3" />
          </button>
        )}
      </div>
      {c.next_follow_up && (() => {
        const d = new Date(c.next_follow_up);
        const overdue = d.getTime() < new Date().setHours(0, 0, 0, 0);
        const today = d.toDateString() === new Date().toDateString();
        return (
          <div className={cn("mt-1.5 flex items-center gap-1 text-xs", overdue ? "font-medium text-danger" : today ? "font-medium text-accent" : "text-fg-2")}>
            <BellRing className="size-3" />Follow up {overdue ? "overdue" : today ? "today" : format(d, "EEE MMM d")}
            {!!c.follow_up_count && <span className="text-fg-3">· {c.follow_up_count} done</span>}
          </div>
        );
      })()}
      {appt && (
        <div className={cn("mt-1.5 flex items-center gap-1 text-xs", appt.soon && !appt.past ? "font-medium text-accent" : appt.past ? "text-fg-3" : "text-fg-2")}>
          <CalendarClock className="size-3" />{appt.text}
        </div>
      )}
      {c.contact?.phone && (
        <a href={`tel:${c.contact.phone}`} onClick={(e) => e.stopPropagation()} onPointerDown={(e) => e.stopPropagation()} className="mt-1 flex w-fit items-center gap-1 text-xs text-fg-2 hover:text-fg hover:underline">
          <Phone className="size-3" />{fmtPhone(c.contact.phone)}
        </a>
      )}
      {c.notes && <div className="mt-1 flex gap-1 text-xs text-fg-3"><StickyNote className="mt-0.5 size-3 shrink-0" /><span className="line-clamp-2">{c.notes}</span></div>}
      {(Number(c.amount_one_time) > 0 || Number(c.amount_recurring) > 0) && (
        <div className="mt-1 flex gap-2 text-xs tabular-nums">
          {Number(c.amount_one_time) > 0 && <span>{money(c.amount_one_time)}</span>}
          {Number(c.amount_recurring) > 0 && <span className="text-success">{money(c.amount_recurring)}/mo</span>}
        </div>
      )}
    </div>
  );
}

const blank = () => ({ contact_id: null as string | null, first_name: "", last_name: "", phone: "", email: "", business: "", appointment: "", notes: "" });

function AddDialog({ stageId, stages, onClose, onAdded }: { stageId: string | null; stages: PipelineStage[]; onClose: () => void; onAdded: () => void }) {
  const [f, setF] = React.useState(blank);
  const [stage, setStage] = React.useState(stageId ?? "");
  const [existing, setExisting] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  React.useEffect(() => { if (stageId) { setF(blank()); setStage(stageId); setExisting(false); } }, [stageId]);
  const set = (k: keyof ReturnType<typeof blank>, v: string | null) => setF((x) => ({ ...x, [k]: v }));

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (existing ? !f.contact_id : !(f.first_name || f.last_name || f.phone || f.email)) { toast.error(existing ? "Pick a person" : "Add a name, phone or email"); return; }
    setSaving(true);
    const r = await addToPipeline({
      contact_id: existing ? f.contact_id : null, first_name: f.first_name, last_name: f.last_name, phone: f.phone, email: f.email,
      business: f.business, appointment_at: fromLocal(f.appointment), notes: f.notes, stage_id: stage,
    });
    setSaving(false);
    if (!r.ok) { toast.error(r.error); return; }
    toast.success("Added to pipeline");
    onClose();
    onAdded();
  };

  return (
    <Dialog open={!!stageId} onOpenChange={(o) => !o && onClose()} title="Add to pipeline"
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" form="pipeline-add" loading={saving}>Add</Button></>}>
      <form id="pipeline-add" onSubmit={submit} className="grid grid-cols-2 gap-3 pb-2">
        <div className="col-span-2 flex gap-1">
          <Button type="button" size="sm" variant={!existing ? "tertiary" : "ghost"} onClick={() => setExisting(false)}>New person</Button>
          <Button type="button" size="sm" variant={existing ? "tertiary" : "ghost"} onClick={() => setExisting(true)}>Someone already in People</Button>
        </div>
        {existing ? (
          <Field label="Person" className="col-span-2"><ContactPicker value={f.contact_id} onChange={(id) => set("contact_id", id)} placeholder="Search your leads…" /></Field>
        ) : <>
          <Field label="First name"><Input autoFocus value={f.first_name} onChange={(e) => set("first_name", e.target.value)} /></Field>
          <Field label="Last name"><Input value={f.last_name} onChange={(e) => set("last_name", e.target.value)} /></Field>
          <Field label="Phone"><Input type="tel" value={f.phone} onChange={(e) => set("phone", e.target.value)} /></Field>
          <Field label="Email"><Input type="email" value={f.email} onChange={(e) => set("email", e.target.value)} /></Field>
        </>}
        <Field label="Business (optional)"><Input value={f.business} onChange={(e) => set("business", e.target.value)} placeholder="Acme Dental" /></Field>
        <Field label="Stage">
          <Select value={stage} onChange={(e) => setStage(e.target.value)}>
            {stages.filter((s) => !s.is_lost).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </Select>
        </Field>
        <Field label="Appointment" className="col-span-2"><Input type="datetime-local" value={f.appointment} onChange={(e) => set("appointment", e.target.value)} /></Field>
        <Field label="Notes" className="col-span-2"><Textarea className="min-h-16" value={f.notes} onChange={(e) => set("notes", e.target.value)} placeholder="What they need, how the call went…" /></Field>
        {!existing && <p className="col-span-2 -mt-1 text-xs text-fg-3">If this phone or email is already in People (e.g. a cold-call lead), that person is reused.</p>}
      </form>
    </Dialog>
  );
}

function EditDialog({ card, stages, onClose, onMove, onSaved }: { card: PipelineCard | null; stages: PipelineStage[]; onClose: () => void; onMove: (stageId: string) => void; onSaved: () => void }) {
  const [appt, setAppt] = React.useState("");
  const [notes, setNotes] = React.useState("");
  const [saving, setSaving] = React.useState(false);
  React.useEffect(() => { if (card) { setAppt(toLocal(card.appointment_at)); setNotes(card.notes ?? ""); } }, [card]);
  if (!card) return null;
  const person = contactLabel(card.contact) || card.name;
  const save = async () => {
    setSaving(true);
    const r = await updatePipelineCard(card.id, { appointment_at: fromLocal(appt), notes: notes.trim() || null });
    setSaving(false);
    if (!r.ok) { toast.error(r.error); return; }
    toast.success("Saved");
    onSaved();
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={person} description={card.name !== person ? card.name : undefined}
      footer={<>
        <span className="mr-auto flex gap-2 text-xs">
          <Link href={`/deals/${card.id}`} className="text-fg-2 hover:underline">Open deal (pricing, contract)</Link>
        </span>
        <Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={saving} onClick={save}>Save</Button>
      </>}>
      <div className="space-y-3">
        <div>
          <div className="mb-1 text-xs text-fg-3">Stage</div>
          <div className="flex flex-wrap gap-1">
            {stages.map((s) => (
              <button key={s.id} onClick={() => s.id !== card.stage_id && onMove(s.id)}
                className={cn("cursor-pointer rounded-md", s.id === card.stage_id ? "ring-2 ring-accent" : "opacity-70 hover:opacity-100")}>
                <Tag color={s.color}>{s.is_lost && <X className="mr-0.5 inline size-3" />}{s.name}</Tag>
              </button>
            ))}
          </div>
        </div>
        {card.contact && (() => {
          const l = leadLinks({ website: card.contact.company?.website, company: card.contact.company?.name, name: person, details: card.contact.custom_fields });
          return (
            <div className="flex flex-wrap items-center gap-2">
              <Link href={`/contacts/${card.contact.id}`} target="_blank"><Button size="sm" variant="primary" icon={UserRound}>Open profile</Button></Link>
              {l.website && <a href={l.website} target="_blank" rel="noreferrer"><Button size="sm" icon={Globe}>{shortUrl(l.website).slice(0, 32)}</Button></a>}
              {l.google && <a href={l.google} target="_blank" rel="noreferrer"><Button size="sm" icon={Search}>{l.googleIsListing ? "Google listing" : "Google"}</Button></a>}
            </div>
          );
        })()}
        {(card.contact?.phone || card.contact?.email) && (
          <div className="flex flex-wrap gap-3 text-[13px]">
            {card.contact?.phone && <a href={`tel:${card.contact.phone}`} className="flex items-center gap-1 hover:underline"><Phone className="size-3.5" />{fmtPhone(card.contact.phone)}</a>}
            {card.contact?.email && <a href={`mailto:${card.contact.email}`} className="text-fg-2 hover:underline">{card.contact.email}</a>}
          </div>
        )}
        <Field label="Appointment"><Input type="datetime-local" value={appt} onChange={(e) => setAppt(e.target.value)} /></Field>
        <Field label="Notes"><Textarea className="min-h-24" value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
      </div>
    </Dialog>
  );
}
