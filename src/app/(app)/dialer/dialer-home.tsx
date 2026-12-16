"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Archive, BarChart3, FileUp, Globe, ListPlus, Pencil, Play, RotateCcw, Search, Users, Zap } from "lucide-react";
import { leadLinks } from "@/lib/lead-links";
import { Page, PageBody, PageHeader } from "@/components/ui/page";
import { Button } from "@/components/ui/button";
import { Card, EmptyState, Spinner } from "@/components/ui/misc";
import { Checkbox, Field, Input, Select, Switch } from "@/components/ui/input";
import { ADVANCE_DELAYS, saveAdvanceDelay, savedAdvanceDelay } from "@/lib/dialer/settings";
import { Tag } from "@/components/ui/badge";
import { Dialog } from "@/components/ui/dialog";
import { Time } from "@/components/ui/time";
import { createClient } from "@/lib/supabase/client";
import { phoneLinesAction } from "@/lib/actions/comms";
import { archiveListAction, assignListAction, renameListAction, resetListAction, startSessionAction } from "@/lib/actions/dialer";
import { useProfile } from "@/components/shell/profile-context";
import { loadUsers, type UserOption } from "@/components/records/pickers";
import { dispositionLabel } from "@/lib/dispositions";
import { areaCity, areaCode, cn, contactLabel, fmtPhone } from "@/lib/utils";
import type { LeadList, VoicemailDrop } from "@/lib/types";
import { ContactsListDialog, LeadImportDialog, isCsv } from "./lead-import";
import { VoicemailManager } from "./voicemails";
import { CallerIdHealthCard, FoldersCard, useCallerIdHealth, useFolders } from "./folders";
import { DialerSettingsPanel } from "./dialer-settings";
import { CallerBanner, CallerSelect, LineMix, useListPhones } from "./caller";

type Counts = { total: number; pending: number; waiting: number; called: number; skipped: number };
type ListRow = LeadList & Counts;
const ZERO: Counts = { total: 0, pending: 0, waiting: 0, called: 0, skipped: 0 };

export function DialerHome() {
  const router = useRouter();
  const [lists, setLists] = useState<ListRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [voicemails, setVoicemails] = useState<VoicemailDrop[]>([]);
  const [lines, setLines] = useState<string[]>([]);
  const [defaultLine, setDefaultLine] = useState<string | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [droppedFile, setDroppedFile] = useState<File | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [contactsOpen, setContactsOpen] = useState(false);
  const [viewList, setViewList] = useState<ListRow | null>(null);
  const [renaming, setRenaming] = useState<ListRow | null>(null);
  const { folders, reload: reloadFolders } = useFolders();
  const lineHealth = useCallerIdHealth();
  const healthOf = (l: string) => lineHealth.find((h) => h.line === l)?.score;
  const profile = useProfile();
  const staff = profile.role === "admin" || profile.role === "ops";
  const [team, setTeam] = useState<UserOption[]>([]);
  useEffect(() => { if (staff) loadUsers().then(setTeam); }, [staff]);
  const nameOf = (id: string | null) => { if (!id) return null; const u = team.find((t) => t.id === id); return u ? u.full_name || u.email : null; };
  /** Only admins and the person who made a list can rename or archive it; a setter just dials what's assigned. */
  const canEdit = (l: ListRow) => staff || l.created_by === profile.id;
  const assign = async (l: ListRow, userId: string | null) => {
    setLists((ls) => ls.map((x) => (x.id === l.id ? { ...x, assigned_to: userId } : x)));
    const r = await assignListAction(l.id, userId);
    if (!r.ok) { toast.error(r.error); load(); return; }
    toast.success(userId ? `Assigned to ${nameOf(userId) ?? "team member"}` : "Unassigned");
  };

  // Session setup
  const [listId, setListId] = useState("");
  const [from, setFrom] = useState<string>("local");
  // Picking a list goes back to local presence, so every lead gets the line closest to them.
  useEffect(() => { setFrom("local"); }, [listId]);
  const listPhones = useListPhones(listId);
  const [voicemailId, setVoicemailId] = useState("");
  const [onlyPending, setOnlyPending] = useState(true);
  const [threshold, setThreshold] = useState(30);
  const [delay, setDelayState] = useState(5);
  useEffect(() => { setDelayState(savedAdvanceDelay()); }, []);
  const setDelay = (v: number) => { setDelayState(v); saveAdvanceDelay(v); };
  const [starting, setStarting] = useState(false);
  const [tab, setTab] = useState<"dialer" | "settings">("dialer");

  const load = useCallback(async () => {
    const sb = createClient();
    const [{ data: ls }, { data: vms }] = await Promise.all([
      sb.from("lead_lists").select("*").is("archived_at", null).order("created_at", { ascending: false }),
      sb.from("voicemail_drops").select("*").order("created_at", { ascending: false }),
    ]);
    const ids = (ls ?? []).map((l) => l.id);
    const counts = new Map<string, Counts>();
    const now = new Date().toISOString();
    if (ids.length) {
      for (let page = 0; page < 30; page++) {
        const { data } = await sb.from("lead_list_items").select("list_id, status, available_at").in("list_id", ids).range(page * 1000, page * 1000 + 999);
        for (const it of data ?? []) {
          const c = counts.get(it.list_id) ?? { ...ZERO };
          c.total++;
          // Recycled leads count as "to call" only once their call-again time has passed.
          if (it.status === "pending" && it.available_at && it.available_at > now) c.waiting++;
          else c[it.status as "pending" | "called" | "skipped"]++;
          counts.set(it.list_id, c);
        }
        if (!data || data.length < 1000) break;
      }
    }
    const rows = (ls ?? []).map((l) => ({ ...(l as LeadList), ...(counts.get(l.id) ?? ZERO) }));
    setLists(rows);
    setVoicemails((vms as VoicemailDrop[]) ?? []);
    setListId((cur) => cur || rows[0]?.id || "");
    setLoading(false);
  }, []);

  // Drag a CSV anywhere on the page to import it (instead of the browser opening the file).
  useEffect(() => {
    let depth = 0;
    const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes("Files");
    const enter = (e: DragEvent) => { if (!hasFiles(e)) return; e.preventDefault(); depth++; setDragOver(true); };
    const over = (e: DragEvent) => { if (hasFiles(e)) e.preventDefault(); };
    const leave = (e: DragEvent) => { if (!hasFiles(e)) return; depth = Math.max(0, depth - 1); if (!depth) setDragOver(false); };
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0; setDragOver(false);
      const f = e.dataTransfer?.files?.[0];
      if (!f) return;
      if (!isCsv(f)) { toast.error("That's not a CSV. In Excel or Google Sheets, save it as CSV first."); return; }
      setDroppedFile(f);
      setTab("dialer");
      setImportOpen(true);
    };
    window.addEventListener("dragenter", enter);
    window.addEventListener("dragover", over);
    window.addEventListener("dragleave", leave);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragenter", enter);
      window.removeEventListener("dragover", over);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("drop", drop);
    };
  }, []);

  useEffect(() => {
    load();
    phoneLinesAction().then((r) => { if (r.ok) { setLines(r.data.lines); setDefaultLine(r.data.defaultLine); } });
  }, [load]);

  const start = async (opts: { listId: string | null; contactIds?: string[]; name?: string }) => {
    setStarting(true);
    const r = await startSessionAction({
      listId: opts.listId, contactIds: opts.contactIds ?? null, name: opts.name ?? null, onlyPending: opts.contactIds?.length ? false : onlyPending,
      fromMode: from === "local" ? "local" : "fixed", fromNumber: from === "local" ? defaultLine : from,
      thresholdSec: threshold, advanceDelaySec: delay, voicemailDropId: voicemailId || null,
    });
    setStarting(false);
    if (!r.ok) return toast.error(r.error);
    router.push(`/dialer/session/${r.data.id}`);
  };

  const selected = lists.find((l) => l.id === listId);

  /** Every quick "Dial" button asks first, so you see (and can change) the number before anything is dialed. */
  type StartOpts = { listId: string | null; contactIds?: string[]; name?: string; label: string; count: number };
  const [confirm, setConfirm] = useState<StartOpts | null>(null);
  const ask = (o: StartOpts) => { setViewList(null); setConfirm(o); };

  return (
    <Page>
      <PageHeader icon={Zap} title="Power Dialer" actions={<>
        <Link href="/cold-calling"><Button size="sm" variant="ghost" icon={BarChart3}>Dashboard</Button></Link>
        <Button size="sm" icon={ListPlus} onClick={() => setContactsOpen(true)}>List from contacts</Button>
        <Button size="sm" variant="primary" icon={FileUp} onClick={() => setImportOpen(true)}>Import CSV</Button>
      </>}>
        <div className="ml-2 flex items-center gap-0.5">
          {(["dialer", "settings"] as const).map((t) => (
            <button key={t} onClick={() => setTab(t)} className={cn("h-6 rounded-md px-2 text-xs cursor-pointer", tab === t ? "bg-active font-medium text-fg" : "text-fg-3 hover:bg-hover")}>
              {t === "dialer" ? "Dialer" : "Settings"}
            </button>
          ))}
        </div>
      </PageHeader>
      <PageBody className="p-4">
        {tab === "settings" ? <DialerSettingsPanel voicemails={voicemails} /> : (
        <div className="space-y-4">
        <ListPicker lists={lists} loading={loading} selectedId={listId} onSelect={setListId} onImport={() => setImportOpen(true)} onRename={setRenaming} canEdit={canEdit} assigneeName={nameOf} />
        {selected && (
          <Card title={<>Leads in {selected.name} <span className="font-normal text-fg-3">· {selected.pending} to call · {selected.called} called</span></>}>
            <LeadSheet list={selected} starting={starting} height="420px" onStart={(ids) => ask({ listId: selected.id, contactIds: ids, label: selected.name, count: ids.length })} />
          </Card>
        )}
        <div className="grid gap-4 lg:grid-cols-[360px_1fr]">
          <div className="space-y-4">
            <Card title="Start a dialing session">
              <div className="space-y-3">
                <div className="rounded-md border border-border-light bg-bg-2 px-2.5 py-2 text-[13px]">
                  <div className="text-xs text-fg-3">Lead list</div>
                  {selected ? <div className="truncate font-medium">{selected.name} <span className="font-normal text-fg-3">· {selected.pending} to call</span></div>
                    : <div className="text-fg-3">Pick a list above</div>}
                </div>
                <Field label="Call from">
                  <CallerSelect value={from} onChange={setFrom} lines={lines} defaultLine={defaultLine} healthOf={healthOf} />
                </Field>
                <CallerBanner choice={from} defaultLine={defaultLine} />
                {from === "local" && <LineMix phones={listPhones} lines={lines} defaultLine={defaultLine} className="px-1" />}
                <Field label="Voicemail drop" hint="Plays when you press Left VM (key 2) during a call.">
                  <Select value={voicemailId} onChange={(e) => setVoicemailId(e.target.value)}>
                    <option value="">None (just log the outcome)</option>
                    {voicemails.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
                  </Select>
                </Field>
                <div className="grid grid-cols-2 gap-2">
                  <Field label="Conversation ≥ (sec)"><Input type="number" min={5} value={threshold} onChange={(e) => setThreshold(Number(e.target.value))} /></Field>
                  <Field label="Time between calls"><Select value={delay} onChange={(e) => setDelay(Number(e.target.value))}>{ADVANCE_DELAYS.map((d) => <option key={d.value} value={d.value}>{d.label}</option>)}</Select></Field>
                </div>
                <label className="flex items-center justify-between text-[13px]">
                  Only leads not called yet
                  <Switch checked={onlyPending} onChange={setOnlyPending} />
                </label>
                <Button variant="primary" icon={Play} className="w-full" loading={starting} disabled={!selected || (onlyPending && !selected.pending)}
                  onClick={() => selected && start({ listId: selected.id })}>
                  Start session{selected ? ` · ${onlyPending ? selected.pending : selected.total} leads` : ""}
                </Button>
              </div>
            </Card>
            <FoldersCard folders={folders} reload={reloadFolders} starting={starting}
              onDial={(ids, name) => ask({ listId: null, contactIds: ids, name, label: name, count: ids.length })} />
            <CallerIdHealthCard rows={lineHealth} />
            <VoicemailManager voicemails={voicemails} onChanged={load} />
          </div>

          <Card title="Lead lists" padded={false}>
            {loading ? <div className="flex justify-center py-10"><Spinner /></div>
              : !lists.length ? <EmptyState icon={Users} title="No lead lists yet" description={staff ? "Import a CSV of leads or build a list from people already in the CRM." : "Lists your admin assigns to you show up here. You can also import your own CSV."}
                  action={<Button variant="primary" icon={FileUp} onClick={() => setImportOpen(true)}>Import CSV</Button>} />
              : (
                <table className="w-full text-[13px]">
                  <thead className="text-left text-xs text-fg-3">
                    <tr className="border-b border-border-light"><th className="px-3 py-2 font-medium">List</th><th className="px-3 py-2 font-medium">Leads</th><th className="px-3 py-2 font-medium">To call</th><th className="px-3 py-2 font-medium">Called</th>{staff && <th className="px-3 py-2 font-medium">Assigned to</th>}<th className="px-3 py-2 font-medium">Created</th><th /></tr>
                  </thead>
                  <tbody>
                    {lists.map((l) => (
                      <tr key={l.id} className="border-b border-border-light last:border-0 hover:bg-hover">
                        <td className="px-3 py-2">
                          <button onClick={() => setViewList(l)} className="font-medium hover:underline cursor-pointer">{l.name}</button>
                          <Tag className="ml-2" color={l.source === "csv" ? "blue" : l.source === "quick" ? "gray" : l.source === "recycled" ? "orange" : "purple"}>{l.source === "csv" ? "CSV" : l.source === "quick" ? "Quick" : l.source === "recycled" ? "Recycled" : "Contacts"}</Tag>
                        </td>
                        <td className="px-3 py-2 tabular-nums">{l.total}</td>
                        <td className="px-3 py-2 tabular-nums">{l.pending}{l.waiting ? <span className="text-fg-4"> · {l.waiting} waiting</span> : null}</td>
                        <td className="px-3 py-2 tabular-nums">{l.called}{l.skipped ? <span className="text-fg-4"> · {l.skipped} skipped</span> : null}</td>
                        {staff && (
                          <td className="px-3 py-2">
                            <Select aria-label={`Assign ${l.name}`} value={l.assigned_to ?? ""} onChange={(e) => assign(l, e.target.value || null)} className="h-7 w-36 text-xs">
                              <option value="">Nobody</option>
                              {team.map((u) => <option key={u.id} value={u.id}>{u.full_name || u.email}{u.id === profile.id ? " (you)" : ""}</option>)}
                            </Select>
                          </td>
                        )}
                        <td className="px-3 py-2 text-fg-3"><Time value={l.created_at} format="date" /></td>
                        <td className="px-3 py-2 text-right whitespace-nowrap">
                          <Button size="xs" variant="ghost" icon={Play} disabled={!l.pending} onClick={() => { setListId(l.id); ask({ listId: l.id, label: l.name, count: onlyPending ? l.pending : l.total }); }}>Dial</Button>
                          {canEdit(l) && <Button size="xs" variant="ghost" icon={Pencil} title="Rename list" onClick={() => setRenaming(l)} />}
                          <Button size="xs" variant="ghost" icon={RotateCcw} title="Put every lead back in the queue"
                            onClick={async () => { const r = await resetListAction(l.id); if (!r.ok) return toast.error(r.error); toast.success("List reset"); load(); }}>Reset</Button>
                          {canEdit(l) && <Button size="xs" variant="ghost" icon={Archive} title="Archive list"
                            onClick={async () => { const r = await archiveListAction(l.id); if (!r.ok) return toast.error(r.error); toast.success("List archived"); load(); }} />}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
          </Card>
        </div>
        </div>
        )}
      </PageBody>

      <LeadImportDialog open={importOpen} file={droppedFile} onOpenChange={(o) => { setImportOpen(o); if (!o) setDroppedFile(null); }} onDone={(id) => { load(); setListId(id); }} />
      {dragOver && (
        <div className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-black/30">
          <div className="flex items-center gap-2 rounded-xl border-2 border-dashed border-accent bg-bg px-8 py-6 text-[15px] font-medium shadow-lg"><FileUp className="size-5 text-accent" />Drop your CSV to import leads</div>
        </div>
      )}
      <ContactsListDialog open={contactsOpen} onOpenChange={setContactsOpen} onDone={(id) => { load(); setListId(id); }} />
      {renaming && <RenameDialog list={renaming} onClose={() => setRenaming(null)} onSaved={() => { setRenaming(null); load(); }} />}
      {viewList && <ListDialog list={viewList} onClose={() => setViewList(null)} starting={starting}
        onStart={(ids) => ask({ listId: viewList.id, contactIds: ids, label: viewList.name, count: ids.length })} />}
      {confirm && (
        <Dialog open onOpenChange={(o) => !o && setConfirm(null)} size="sm" title="Start dialing?"
          description={`${confirm.label} · ${confirm.count} lead${confirm.count === 1 ? "" : "s"}`}
          footer={<><Button onClick={() => setConfirm(null)}>Cancel</Button>
            <Button variant="primary" icon={Play} loading={starting} onClick={async () => { const o = confirm; await start(o); setConfirm(null); }}>Start dialing</Button></>}>
          <div className="space-y-3">
            <Field label="Call from">
              <CallerSelect value={from} onChange={setFrom} lines={lines} defaultLine={defaultLine} healthOf={healthOf} />
            </Field>
            <CallerBanner choice={from} defaultLine={defaultLine} />
            {from === "local" && confirm.listId === listId && <LineMix phones={listPhones} lines={lines} defaultLine={defaultLine} className="px-1" />}
          </div>
        </Dialog>
      )}
    </Page>
  );
}

const SOURCE: Record<string, { label: string; color: "blue" | "gray" | "orange" | "purple" }> = {
  csv: { label: "CSV", color: "blue" }, quick: { label: "Quick", color: "gray" }, recycled: { label: "Recycled", color: "orange" }, contacts: { label: "Contacts", color: "purple" },
};

/** Card picker for which lead list to dial. */
function ListPicker({ lists, loading, selectedId, onSelect, onImport, onRename, canEdit, assigneeName }: {
  lists: ListRow[]; loading: boolean; selectedId: string; onSelect: (id: string) => void; onImport: () => void; onRename: (l: ListRow) => void;
  canEdit: (l: ListRow) => boolean; assigneeName: (id: string | null) => string | null;
}) {
  const [q, setQ] = useState("");
  const [all, setAll] = useState(false);
  const shown = useMemo(() => {
    const n = q.trim().toLowerCase();
    const f = n ? lists.filter((l) => l.name.toLowerCase().includes(n)) : lists;
    return all || n ? f : f.slice(0, 8);
  }, [lists, q, all]);
  if (loading) return <Card><div className="flex justify-center py-6"><Spinner /></div></Card>;
  if (!lists.length) return null;
  return (
    <Card title="Choose a lead list" actions={lists.length > 3 ? <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search lists" className="h-7 w-48 text-xs" /> : undefined}>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
        {shown.map((l) => {
          const active = l.id === selectedId;
          const done = l.total ? Math.round(((l.called + l.skipped) / l.total) * 100) : 0;
          const src = SOURCE[l.source] ?? SOURCE.contacts;
          return (
            <div key={l.id} role="button" tabIndex={0} onClick={() => onSelect(l.id)} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onSelect(l.id); } }}
              className={cn("group rounded-lg border p-3 text-left transition-colors cursor-pointer",
                active ? "border-accent bg-accent/5 ring-1 ring-accent" : "border-border hover:border-fg-4 hover:bg-hover")}>
              <div className="flex items-start gap-2">
                <span className="min-w-0 flex-1 truncate text-[13px] font-semibold" title={l.name}>{l.name}</span>
                {canEdit(l) && <button type="button" title="Rename list" aria-label={`Rename ${l.name}`} onClick={(e) => { e.stopPropagation(); onRename(l); }}
                  className="rounded-sm p-0.5 text-fg-4 opacity-0 hover:text-fg group-hover:opacity-100 focus:opacity-100 cursor-pointer"><Pencil className="size-3.5" /></button>}
                <Tag color={src.color}>{src.label}</Tag>
              </div>
              <div className="mt-2 flex items-baseline gap-1">
                <span className={cn("text-2xl font-semibold tabular-nums", l.pending ? "text-fg" : "text-fg-4")}>{l.pending}</span>
                <span className="text-xs text-fg-3">to call</span>
                <span className="ml-auto text-xs text-fg-3 tabular-nums">{l.total} leads</span>
              </div>
              <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-bg-2">
                <div className="h-full rounded-full bg-accent" style={{ width: `${done}%` }} />
              </div>
              <div className="mt-1.5 flex items-center text-[11px] text-fg-4">
                <span>{done}% done{l.waiting ? ` · ${l.waiting} waiting` : ""}{assigneeName(l.assigned_to) ? ` · ${assigneeName(l.assigned_to)}` : ""}</span>
                <span className="ml-auto"><Time value={l.created_at} format="date" /></span>
              </div>
            </div>
          );
        })}
        {!q && !all && lists.length > 8 && (
          <button onClick={() => setAll(true)} className="rounded-lg border border-dashed border-border p-3 text-[13px] text-fg-3 hover:bg-hover cursor-pointer">Show all {lists.length} lists</button>
        )}
        {!q && (all || lists.length <= 8) && (
          <button onClick={onImport} className="flex items-center justify-center gap-1.5 rounded-lg border border-dashed border-border p-3 text-[13px] text-fg-3 hover:bg-hover cursor-pointer"><FileUp className="size-4" /> Import a new list</button>
        )}
        {q && !shown.length && <p className="text-xs text-fg-3">No lists match “{q}”.</p>}
      </div>
    </Card>
  );
}

function RenameDialog({ list, onClose, onSaved }: { list: ListRow; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(list.name);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    const r = await renameListAction(list.id, name);
    setBusy(false);
    if (!r.ok) return toast.error(r.error);
    toast.success("List renamed");
    onSaved();
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} size="sm" title="Rename list"
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} disabled={!name.trim() || name.trim() === list.name} onClick={save}>Save</Button></>}>
      <form onSubmit={(e) => { e.preventDefault(); if (name.trim()) save(); }}>
        <Field label="List name"><Input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Ottawa landscapers" /></Field>
      </form>
    </Dialog>
  );
}

interface ItemRow { contact_id: string; status: string; last_outcome: string | null; last_called_at: string | null; notes: string | null; added_at: string | null; created_at: string; available_at: string | null; attempts: number; contact: { first_name: string | null; last_name: string | null; email: string | null; phone: string | null; title: string | null; do_not_contact: boolean; phone_bad: boolean; custom_fields: Record<string, unknown> | null; company: { name: string; website: string | null } | null } | null }

const cell = (v: unknown) => (v == null ? "" : typeof v === "object" ? JSON.stringify(v) : String(v).trim());
const th = "sticky top-0 z-10 whitespace-nowrap border-b border-r border-border bg-bg-2 px-2 py-1.5 text-left font-medium last:border-r-0";
const td = "max-w-[260px] truncate whitespace-nowrap border-b border-r border-border-light px-2 py-1 last:border-r-0";

/** A list's leads as a spreadsheet: every column from the import, search, and tick some to dial just those. */
function LeadSheet({ list, onStart, starting, height = "60vh" }: { list: ListRow; onStart: (ids: string[]) => void; starting: boolean; height?: string }) {
  const [items, setItems] = useState<ItemRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [q, setQ] = useState("");
  useEffect(() => {
    setLoading(true);
    setSel(new Set());
    createClient().from("lead_list_items")
      .select("contact_id, status, last_outcome, last_called_at, notes, added_at, created_at, available_at, attempts, contact:contacts(first_name, last_name, email, phone, title, do_not_contact, phone_bad, custom_fields, company:companies(name, website))")
      .eq("list_id", list.id).order("position").limit(5000)
      .then(({ data }) => { setItems((data as unknown as ItemRow[]) ?? []); setLoading(false); });
  }, [list.id, list.total, list.called, list.skipped]);
  /** Extra CSV columns (city, website, etc.), in the order they first appear. */
  const extra = useMemo(() => {
    const keys: string[] = [];
    for (const i of items) for (const [k, v] of Object.entries(i.contact?.custom_fields ?? {})) if (cell(v) && !keys.includes(k)) keys.push(k);
    return keys;
  }, [items]);
  const has = useMemo(() => ({
    company: items.some((i) => i.contact?.company?.name), title: items.some((i) => i.contact?.title),
    email: items.some((i) => i.contact?.email), notes: items.some((i) => i.notes),
  }), [items]);
  const recycled = list.source === "recycled";
  // Recycled list: filter by the lead's area code.
  const [area, setArea] = useState("");
  useEffect(() => { setArea(""); }, [list.id]);
  const areas = useMemo(() => {
    if (!recycled) return [];
    const n = new Map<string, number>();
    for (const i of items) { const a = areaCode(i.contact?.phone); if (a.length === 3) n.set(a, (n.get(a) ?? 0) + 1); }
    return [...n.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  }, [items, recycled]);
  const shown = useMemo(() => {
    const n = q.trim().toLowerCase();
    const byArea = area ? items.filter((i) => areaCode(i.contact?.phone) === area) : items;
    if (!n) return byArea;
    return byArea.filter((i) => [contactLabel(i.contact ?? {}), i.contact?.phone, i.contact?.email, i.contact?.company?.name, i.contact?.title, i.notes,
      ...Object.values(i.contact?.custom_fields ?? {}).map(cell)].some((s) => s?.toLowerCase().includes(n)));
  }, [items, q, area]);
  const rowNum = useMemo(() => new Map(items.map((i, n) => [i.contact_id, n + 1])), [items]);
  const dialable = (i: ItemRow) => !!i.contact?.phone && !i.contact.do_not_contact && !i.contact.phone_bad;
  /** Leads in the chosen area code that are due now (pending and past their call-again time). */
  const areaReady = useMemo(() => {
    if (!area) return [];
    const now = new Date();
    return items.filter((i) => areaCode(i.contact?.phone) === area && dialable(i) && i.status === "pending" && (!i.available_at || new Date(i.available_at) <= now))
      .map((i) => i.contact_id);
  }, [items, area]);
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search any column" className="h-7 w-64 text-xs" />
        {areas.length > 0 && (
          <Select aria-label="Area code" value={area} onChange={(e) => { setArea(e.target.value); setSel(new Set()); }} className="h-7 w-48 text-xs">
            <option value="">All area codes</option>
            {areas.map(([a, n]) => <option key={a} value={a}>{a}{areaCity(a) ? ` · ${areaCity(a)}` : ""} ({n})</option>)}
          </Select>
        )}
        <span className="text-xs text-fg-3">{q || area ? `${shown.length} of ${items.length}` : `${items.length}`} leads{sel.size ? ` · ${sel.size} selected` : " · tick leads to dial only those"}</span>
        <div className="ml-auto flex items-center gap-2">
          {area && (
            <Button size="xs" icon={Play} loading={starting} disabled={!areaReady.length} onClick={() => onStart(areaReady)}
              title="Dial every lead in this area code that's due now">Dial {area} · {areaReady.length} ready</Button>
          )}
          <Button size="xs" variant="primary" icon={Play} loading={starting} disabled={!sel.size} onClick={() => onStart([...sel])}>Dial selected</Button>
        </div>
      </div>
      {loading ? <div className="flex justify-center py-8"><Spinner /></div> : !items.length ? <p className="py-6 text-center text-xs text-fg-3">This list has no leads.</p> : (
        <div className="overflow-auto rounded-md border border-border" style={{ maxHeight: height }}>
          <table className="min-w-full border-separate border-spacing-0 text-[12px]">
            <thead className="text-fg-3">
              <tr>
                <th className={cn(th, "w-8")}><Checkbox checked={shown.some(dialable) && shown.filter(dialable).every((i) => sel.has(i.contact_id))}
                  onChange={(e) => setSel(e.target.checked ? new Set(shown.filter(dialable).map((i) => i.contact_id)) : new Set())} /></th>
                <th className={cn(th, "w-10 text-right")}>#</th>
                <th className={th}>Name</th><th className={th}>Phone</th><th className={th}>Links</th>
                {has.company && <th className={th}>Company</th>}{has.title && <th className={th}>Title</th>}{has.email && <th className={th}>Email</th>}
                {extra.map((k) => <th key={k} className={cn(th, "capitalize")}>{k.replace(/_/g, " ")}</th>)}
                <th className={th}>Status</th><th className={th}>Last outcome</th><th className={th}>Last called</th>
                {has.notes && <th className={th}>Notes</th>}
                {recycled && <><th className={th}>Call again</th><th className={th}>Attempts</th></>}
              </tr>
            </thead>
            <tbody>
              {shown.map((i) => {
                const c = i.contact;
                return (
                  <tr key={i.contact_id} className={cn("hover:bg-hover", !dialable(i) && "text-fg-4", sel.has(i.contact_id) && "bg-accent/5")}>
                    <td className={td}><Checkbox disabled={!dialable(i)} checked={sel.has(i.contact_id)}
                      onChange={(e) => setSel((s) => { const n = new Set(s); if (e.target.checked) n.add(i.contact_id); else n.delete(i.contact_id); return n; })} /></td>
                    <td className={cn(td, "text-right tabular-nums text-fg-4")}>{rowNum.get(i.contact_id)}</td>
                    <td className={td}><Link href={`/contacts/${i.contact_id}`} className="font-medium hover:underline">{contactLabel(c ?? {}) || "Unnamed"}</Link></td>
                    <td className={cn(td, "tabular-nums")}>{fmtPhone(c?.phone)}{c?.phone_bad && <Tag className="ml-1" color="red">Bad</Tag>}{c?.do_not_contact && <Tag className="ml-1" color="red">DNC</Tag>}</td>
                    <td className={td}><LeadLinks c={c} /></td>
                    {has.company && <td className={td} title={c?.company?.name ?? ""}>{c?.company?.name}</td>}
                    {has.title && <td className={td} title={c?.title ?? ""}>{c?.title}</td>}
                    {has.email && <td className={td} title={c?.email ?? ""}>{c?.email}</td>}
                    {extra.map((k) => { const v = cell(c?.custom_fields?.[k]); return <td key={k} className={td} title={v}>{v}</td>; })}
                    <td className={cn(td, "capitalize text-fg-3")}>{i.status}</td>
                    <td className={td}>{dispositionLabel(i.last_outcome) ?? <span className="text-fg-4">—</span>}</td>
                    <td className={cn(td, "text-fg-3")}>{i.last_called_at ? <Time value={i.last_called_at} format="date" /> : "—"}</td>
                    {has.notes && <td className={td} title={i.notes ?? ""}>{i.notes}</td>}
                    {recycled && <>
                      <td className={cn(td, "text-fg-3")}>{i.status !== "pending" ? "—" : i.available_at && new Date(i.available_at) > new Date() ? <Time value={i.available_at} format="datetime" /> : "Now"}</td>
                      <td className={cn(td, "tabular-nums text-fg-3")}>{i.attempts}</td>
                    </>}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/** Website + Google links for a lead row (Google search when there's no saved listing). */
function LeadLinks({ c }: { c: ItemRow["contact"] }) {
  if (!c) return null;
  const l = leadLinks({ website: c.company?.website, company: c.company?.name, name: contactLabel(c), details: c.custom_fields });
  return (
    <span className="inline-flex items-center gap-2">
      {l.website && <a href={l.website} target="_blank" rel="noreferrer" title={l.website} className="text-accent hover:opacity-80"><Globe className="size-3.5" /></a>}
      {l.google && <a href={l.google} target="_blank" rel="noreferrer" title={l.googleIsListing ? "Google listing" : "Search Google"} className="text-accent hover:opacity-80"><Search className="size-3.5" /></a>}
    </span>
  );
}

function ListDialog({ list, onClose, onStart, starting }: { list: ListRow; onClose: () => void; onStart: (ids: string[]) => void; starting: boolean }) {
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} size="xl" title={list.name} description={`${list.total} leads · ${list.pending} to call · ${list.called} called`}
      footer={<Button onClick={onClose}>Close</Button>}>
      <LeadSheet list={list} onStart={onStart} starting={starting} />
    </Dialog>
  );
}
