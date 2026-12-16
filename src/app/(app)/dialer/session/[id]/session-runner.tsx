"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import {
  ArrowLeftRight, Ban, Building2, CalendarCheck, CalendarClock, ChevronRight, Loader2, Mic, MicOff, Pause, Phone, PhoneOff, Play, Send, SkipForward, Square, Voicemail, Zap,
  Flame, Globe, ListTodo, Search,
} from "lucide-react";
import { Page, PageBody, PageHeader } from "@/components/ui/page";
import { Button } from "@/components/ui/button";
import { Card, EmptyState, Kbd, Spinner } from "@/components/ui/misc";
import { Input, Select, Textarea } from "@/components/ui/input";
import { Tag } from "@/components/ui/badge";
import { Dialog } from "@/components/ui/dialog";
import { Time } from "@/components/ui/time";
import { StatusLine, usePhone } from "@/components/comms/dialer";
import { fmtDuration } from "@/components/comms/calls";
import { SessionSummary } from "@/components/dialer/session-summary";
import { HealthMeter } from "@/components/dialer/health";
import { useCallerIdHealth, useFolders } from "../../folders";
import { createClient } from "@/lib/supabase/client";
import { phoneLinesAction, updateCallAction } from "@/lib/actions/comms";
import {
  createCallbackTaskAction, createLeadTaskAction, endSessionAction, leadHistoryAction, loadSessionAction, markDncAction, moveToFolderAction, sendTemplateAction,
  setSessionCallerAction, setSessionDelayAction, setSessionPositionAction, startSessionAction, voicemailUrlAction, type SessionLead,
} from "@/lib/actions/dialer";
import { addToWarmAction } from "@/lib/actions/pipeline";
import { DISPOSITIONS, dispositionLabel } from "@/lib/dispositions";
import { computeStats, fmtSecs, type CallLite, type DialStats } from "@/lib/dialer/stats";
import { cn, fmtPhone, lineLabel, localLine, withTimeout } from "@/lib/utils";
import type { DialSession, Template } from "@/lib/types";
import { ADVANCE_DELAYS, callingWindow, DEFAULT_DIALER_SETTINGS, saveAdvanceDelay, type DialerSettings } from "@/lib/dialer/settings";
import { EditLeadDialog } from "./edit-lead";
import { prettyKey } from "@/lib/csv-mapping";
import { GoogleBookDialog } from "@/components/pipeline/google-book-dialog";
import { leadLinks, shortUrl } from "@/lib/lead-links";
import { CallerBanner, CallerSelect, LineMix, useListPhones, type CallerChoice } from "../../caller";

type Stage = "ready" | "dialing" | "wrapup" | "callback" | "countdown" | "done" | "ended";
type History = { health: SessionLead["health"]; folderId: string | null; calls: { id: string; direction: string; started_at: string; duration_sec: number | null; status: string; disposition: string | null; notes: string | null }[]; activities: { id: string; type: string; title: string; body: string | null; created_at: string }[] };

const KEY_OUTCOMES = DISPOSITIONS.map((d) => d.value); // keys 1–6
const isTyping = (t: EventTarget | null) => t instanceof HTMLElement && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable);

function tomorrowAt10() {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  d.setHours(10, 0, 0, 0);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T10:00`;
}

export function SessionRunner({ id }: { id: string }) {
  const p = usePhone();
  const [session, setSession] = useState<DialSession | null>(null);
  const [leads, setLeads] = useState<SessionLead[]>([]);
  const [calls, setCalls] = useState<(CallLite & { id: string; contact_id: string | null })[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [lines, setLines] = useState<string[]>([]);
  const [defaultLine, setDefaultLine] = useState<string | null>(null);
  const [switchingList, setSwitchingList] = useState(false);
  const router = useRouter();
  const [templates, setTemplates] = useState<Template[]>([]);
  const [vm, setVm] = useState<{ id: string; name: string; url: string | null } | null>(null);
  const [settings, setSettings] = useState<DialerSettings>(DEFAULT_DIALER_SETTINGS);
  const [held, setHeld] = useState(0);
  const [editing, setEditing] = useState(false);
  const [booking, setBooking] = useState(false);
  const [tasking, setTasking] = useState(false);

  const [pos, setPos] = useState(0);
  const [stage, setStage] = useState<Stage>("ready");
  const [paused, setPaused] = useState(false);
  const [waitMsg, setWaitMsg] = useState<string | null>(null);
  const [countdown, setCountdown] = useState(0);
  const [notes, setNotes] = useState("");
  const [savedNotes, setSavedNotes] = useState("");
  const [lastCallId, setLastCallId] = useState<string | null>(null);
  const [lastOutcome, setLastOutcome] = useState<string | null>(null);
  const [callbackAt, setCallbackAt] = useState(tomorrowAt10());
  const [history, setHistory] = useState<History | null>(null);
  const { folders, reload: reloadFolders } = useFolders();
  const lineHealth = useCallerIdHealth();
  /** Fresh history, number health and folder for a lead. */
  const refreshLead = useCallback((contactId: string) => leadHistoryAction(contactId).then((r) => {
    if (!r.ok) return;
    setHistory(r.data as History);
    setLeads((ls) => ls.map((x) => (x.id === contactId ? { ...x, health: r.data.health, folderId: r.data.folderId } : x)));
  }), []);
  const [templateId, setTemplateId] = useState("");
  const [sending, setSending] = useState(false);
  const [confirmEnd, setConfirmEnd] = useState(false);
  const [summary, setSummary] = useState<DialStats | null>(null);
  const [ending, setEnding] = useState(false);
  const [now, setNow] = useState(Date.now());

  const lead = leads[pos] as SessionLead | undefined;
  const fromFor = useCallback((l: SessionLead | undefined) => {
    if (!session || !l) return null;
    return session.from_mode === "local" ? localLine(l.phone, lines, session.from_number) : session.from_number;
  }, [session, lines]);

  // ── Load ──
  useEffect(() => {
    loadSessionAction(id).then(async (r) => {
      if (!r.ok) return setError(r.error);
      const { session: s, leads: ls, calls: cs, voicemail, settings: st } = r.data;
      setSettings(st);
      setSession(s);
      setLeads(ls);
      setCalls(cs);
      setPos(Math.min(s.position, ls.length));
      if (s.ended_at) { setSummary(s.stats); setStage("ended"); }
      else if (s.position >= ls.length) setStage("done");
      if (voicemail) {
        const u = await voicemailUrlAction(voicemail.id);
        setVm({ ...voicemail, url: u.ok ? u.data.url : null });
      }
    });
    phoneLinesAction().then((r) => { if (r.ok) { setLines(r.data.lines); setDefaultLine(r.data.defaultLine); } });
    createClient().from("templates").select("*").order("name").then(({ data }) => setTemplates((data as Template[]) ?? []));
  }, [id]);

  const reloadCalls = useCallback(async () => {
    const { data } = await createClient().from("calls").select("id, contact_id, started_at, duration_sec, status, disposition, from_number").eq("dial_session_id", id).order("started_at");
    setCalls((data as typeof calls) ?? []);
  }, [id]);

  // Lead history for the card.
  useEffect(() => {
    if (!lead) return setHistory(null);
    setHistory(null);
    refreshLead(lead.id);
  }, [lead?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (stage !== "dialing" && session?.ended_at == null) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [stage, session?.ended_at]);

  // ── Dialing ──
  const ended = useRef(false);
  /** Last position we advanced from, so a double press / re-run countdown can't skip a lead. */
  const advancedFrom = useRef(-1);
  useEffect(() => { ended.current = stage === "ended"; }, [stage]);
  const dial = useCallback(async (index: number) => {
    if (!session || ended.current) return;
    // Walk past leads that can't be called right now in one pass (no per-lead pop-ups or saves).
    let i = index;
    const skipped: string[] = [];
    let heldNow = 0;
    let firstHold: ReturnType<typeof callingWindow> | null = null;
    let firstHeldAt = -1;
    for (; i < leads.length; i++) {
      const l = leads[i];
      if (l.doNotContact || l.phoneBad || !l.phone) { skipped.push(l.id); continue; }
      // Calling hours (lead's local time): hold them — they stay "to call" in the list for a later session.
      const w = callingWindow(l.phone, settings.callingHours);
      if (!w.allowed) { heldNow++; firstHold ??= w; if (firstHeldAt < 0) firstHeldAt = i; continue; }
      break;
    }
    // Nobody left who can be called right now: wait at the first held lead instead of finishing the session.
    if (i >= leads.length && heldNow > 0) {
      for (const sid of skipped) await setSessionPositionAction(id, firstHeldAt, sid);
      setPos(firstHeldAt);
      setStage("ready");
      setPaused(true);
      setWaitMsg(`Outside calling hours — it's ${firstHold!.localTime} in ${firstHold!.city} (hours ${firstHold!.window}). Nobody on this list can be called right now; all ${heldNow} leads are still in your list. Press Start dialing once it's calling hours.`);
      return;
    }
    setWaitMsg(null);
    if (i !== index) {
      setPos(i);
      setHeld((h) => h + heldNow);
      for (const sid of skipped) await setSessionPositionAction(id, i, sid);
      if (!skipped.length) await setSessionPositionAction(id, i, null);
      const bits = [skipped.length && `skipped ${skipped.length} (Do Not Contact / bad number / no phone)`,
        heldNow && `held ${heldNow} outside calling hours${firstHold ? ` (it's ${firstHold.localTime} in ${firstHold.city}, hours ${firstHold.window})` : ""}`].filter(Boolean).join(" · ");
      toast(bits.charAt(0).toUpperCase() + bits.slice(1), { duration: 8000 });
    }
    if (ended.current) return;
    if (i >= leads.length) { setStage("done"); return; }
    const l = leads[i];
    setNotes(""); setSavedNotes(""); setLastCallId(null); setLastOutcome(null); setCallbackAt(tomorrowAt10());
    setStage("dialing");
    const ok = await p.call({ phone: l.phone!, contactId: l.id, name: l.name }, { from: fromFor(l), dialSessionId: id, stay: true });
    advancedFrom.current = -1;
    if (!ok) { setStage("ready"); setPaused(true); }
  }, [session, leads, p, fromFor, id, settings.callingHours]);

  const goTo = useCallback((next: number, skipId?: string | null) => {
    if (advancedFrom.current === pos) return;
    advancedFrom.current = pos;
    // Notes typed after the outcome was saved still belong on that call (saved in the background).
    if (lastCallId && notes.trim() && notes !== savedNotes) {
      updateCallAction(lastCallId, { notes: notes.trim() }).then((r) => { if (!r.ok) toast.error(`Notes not saved: ${r.error}`); });
    }
    setPos(next);
    if (next >= leads.length) setStage("done");
    else if (paused) { setStage("ready"); setNotes(""); }
    // Leave "countdown" right away so the countdown effect can't fire again; dial() sets the final stage.
    // Dial first: the position save below then queues behind the call log instead of in front of it.
    else { setStage("dialing"); dial(next); }
    setSessionPositionAction(id, next, skipId ?? null).then((r) => { if (!r.ok) toast.error(r.error); });
  }, [pos, lastCallId, notes, savedNotes, id, leads.length, paused, dial]);

  /** Outcome saved (and call over): callback form or countdown to the next lead. */
  const afterOutcome = useCallback((disposition: string) => {
    setLastOutcome(disposition);
    setLeads((ls) => ls.map((x, i) => (i === pos ? { ...x, lastOutcome: disposition, phoneBad: x.phoneBad || disposition === "bad_number" } : x)));
    // Stats refresh when the save lands (savedTick). Only refresh this lead's history if we're staying on it.
    if (disposition === "callback") { if (lead) refreshLead(lead.id); setStage("callback"); return; }
    setCountdown(session?.advance_delay_sec ?? 5);
    setStage("countdown");
  }, [pos, lead, session?.advance_delay_sec, refreshLead]);

  // A call's final save landed: refresh the session stats (direct DB read, doesn't queue behind dialer requests).
  useEffect(() => { if (p.savedTick) reloadCalls(); }, [p.savedTick, reloadCalls]);

  const finish = useCallback(async (disposition: string) => {
    const callId = p.wrapup?.dbId ?? null;
    await p.finishWrapup(disposition, notes); // returns immediately; the save runs in the background
    setLastCallId(callId);
    setSavedNotes(notes);
    afterOutcome(disposition);
  }, [p, notes, afterOutcome]);

  // The dialer reports the call ended: if an outcome was already picked during the call, move on.
  const prevPhase = useRef(p.phase);
  useEffect(() => {
    const was = prevPhase.current;
    prevPhase.current = p.phase;
    if (stage !== "dialing" || was === p.phase) return;
    if (p.phase === "wrapup" && p.wrapup) {
      if (p.wrapup.disposition) finish(p.wrapup.disposition);
      else setStage("wrapup");
    } else if (p.phase === "idle" && was !== "idle" && was !== "wrapup") {
      // Dropped straight back to idle without a wrap-up: the call never got logged/connected.
      setStage("ready"); setPaused(true);
      toast.error("The call didn't go through — press Resume to retry or S to skip");
    }
  }, [p.phase, p.wrapup, stage, finish]);

  // Countdown → next lead.
  useEffect(() => {
    if (stage !== "countdown" || paused) return;
    if (countdown <= 0) { goTo(pos + 1); return; }
    const t = setTimeout(() => setCountdown((c) => c - 1), 1000);
    return () => clearTimeout(t);
  }, [stage, paused, countdown, pos, goTo]);

  const live = stage === "dialing" && (p.phase === "connecting" || p.phase === "ringing" || p.phase === "active" || p.phase === "held");

  const pickOutcome = async (d: string) => {
    if (stage === "dialing") {
      if (!p.meta?.dbId) return toast.error("Still connecting — wait a second, or press Hang up to cancel");
      if (d === "voicemail" && vm?.url && p.phase === "active") { await p.dropVoicemail(vm.url, vm.id); return; }
      p.endWithOutcome(d);
      return;
    }
    if (stage === "wrapup") return finish(d);
    if ((stage === "countdown" || stage === "callback") && lastCallId && d !== lastOutcome) {
      // Change of mind: update the saved outcome.
      const r = await updateCallAction(lastCallId, { disposition: d });
      if (!r.ok) return toast.error(r.error);
      afterOutcome(d);
    }
  };

  const skip = () => {
    if (live) return toast.error("Hang up first (or pick an outcome)");
    if (!lead || stage === "done" || stage === "ended") return;
    goTo(pos + 1, stage === "ready" ? lead.id : null);
  };
  const togglePause = () => {
    setPaused((v) => !v);
  };
  const resume = () => {
    setPaused(false);
    if (stage === "ready" && lead) dial(pos);
  };
  const dnc = async () => {
    if (!lead) return;
    const r = await markDncAction(lead.id);
    if (!r.ok) return toast.error(r.error);
    setLeads((ls) => ls.map((x, i) => (i === pos ? { ...x, doNotContact: true } : x)));
    toast.success(`${lead.name} marked Do Not Contact`);
    if (stage === "dialing" || stage === "wrapup") pickOutcome("not_interested");
  };
  const openTask = () => {
    if (stage === "countdown") setPaused(true);
    setTasking(true);
  };
  const openBooking = () => {
    if (stage === "countdown") setPaused(true);
    setBooking(true);
  };
  /** A meeting got booked from the embedded scheduler: log the call as Interested / Booked (without hanging up). */
  const onBooked = useCallback(async () => {
    if (stage === "dialing" && p.meta?.dbId) await p.setOutcome("interested");
    else if (stage === "wrapup") await finish("interested");
    else if ((stage === "countdown" || stage === "callback") && lastCallId && lastOutcome !== "interested") {
      const r = await updateCallAction(lastCallId, { disposition: "interested" });
      if (r.ok) afterOutcome("interested");
    }
    if (lead) refreshLead(lead.id);
  }, [stage, p, finish, lastCallId, lastOutcome, afterOutcome, lead, refreshLead]);

  const saveCallback = async () => {
    if (!lead) return;
    const r = await createCallbackTaskAction({ contactId: lead.id, dueAt: new Date(callbackAt).toISOString(), note: notes || null, callId: lastCallId });
    if (!r.ok) return toast.error(r.error);
    toast.success("Call back task created");
    setCountdown(session?.advance_delay_sec ?? 5);
    setStage("countdown");
  };
  const [warming, setWarming] = useState(false);
  const addWarm = async () => {
    if (!lead) return;
    setWarming(true);
    const r = await addToWarmAction(lead.id, notes.trim() || null);
    setWarming(false);
    if (!r.ok) { toast.error(r.error); return; }
    toast.success(r.data.added ? "Added to Warm — follow-up scheduled" : "Already in your pipeline");
  };
  const sendTemplate = async () => {
    if (!lead || !templateId) return;
    setSending(true);
    const r = await sendTemplateAction({ contactId: lead.id, templateId, from: fromFor(lead) });
    setSending(false);
    if (!r.ok) return toast.error(r.error);
    toast.success(r.data.channel === "sms" ? "Text sent" : "Email sent");
  };
  /** Change the gap between calls mid-session. Applies to the next countdown (or the current one). */
  const changeDelay = async (sec: number) => {
    if (!session) return;
    const prev = session.advance_delay_sec;
    setSession({ ...session, advance_delay_sec: sec });
    saveAdvanceDelay(sec);
    if (stage === "countdown") setCountdown((c) => Math.min(c, sec));
    const r = await setSessionDelayAction(id, sec);
    if (!r.ok) { setSession((s) => (s ? { ...s, advance_delay_sec: prev } : s)); toast.error(r.error); }
  };

  /** Change the caller ID mid-session. Takes effect from the next call. */
  const changeCaller = async (v: CallerChoice) => {
    if (!session) return;
    const r = await setSessionCallerAction(id, v === "local" ? "local" : "fixed", v === "local" ? (defaultLine ?? session.from_number) : v);
    if (!r.ok) return toast.error(r.error);
    setSession({ ...session, from_mode: r.data.fromMode, from_number: r.data.fromNumber });
    toast.success(`${v === "local" ? "Local presence" : `Calling from ${lineLabel(v)}`}${live ? " from the next call" : ""}`);
  };

  /** Move to another lead list: start a new session on it (same settings), then close this one. */
  const switchList = async (listId: string, caller: CallerChoice) => {
    if (!session) return;
    if (live) return toast.error("Hang up first, then switch lists");
    if (lastCallId && notes.trim() && notes !== savedNotes) await updateCallAction(lastCallId, { notes: notes.trim() });
    const r = await startSessionAction({
      listId, onlyPending: true, fromMode: caller === "local" ? "local" : "fixed", fromNumber: caller === "local" ? (defaultLine ?? session.from_number) : caller,
      thresholdSec: session.conversation_threshold_sec, advanceDelaySec: session.advance_delay_sec, voicemailDropId: session.voicemail_drop_id,
    });
    if (!r.ok) return toast.error(r.error);
    await endSessionAction(id);
    router.push(`/dialer/session/${r.data.id}`);
  };

  const end = async () => {
    setEnding(true);
    ended.current = true; // stop any in-flight dial from starting the next call
    if (live || stage === "dialing") p.hangup();
    let r: Awaited<ReturnType<typeof endSessionAction>>;
    try {
      if (lastCallId && notes.trim() && notes !== savedNotes) await withTimeout(updateCallAction(lastCallId, { notes: notes.trim() }), 10000).catch(() => {});
      r = await withTimeout(endSessionAction(id), 15000, "The server didn't respond — reload the page and end the session again (your calls are saved)");
    } catch (e) {
      ended.current = false;
      setEnding(false);
      return toast.error(e instanceof Error ? e.message : "Couldn't end the session");
    }
    setEnding(false);
    setConfirmEnd(false);
    if (!r.ok) { ended.current = false; return toast.error(r.error); }
    setSummary(r.data);
    setStage("ended");
  };

  // ── Keyboard: 1–6 outcomes, S skip, P pause, D DNC, E end, Enter = start / next now ──
  const keys = useRef<(e: KeyboardEvent) => void>(() => {});
  keys.current = (e: KeyboardEvent) => {
    if (isTyping(e.target) || e.metaKey || e.ctrlKey || e.altKey || stage === "ended" || confirmEnd || booking || tasking || editing || switchingList) return;
    const k = e.key.toLowerCase();
    const i = Number(k) - 1;
    if (i >= 0 && i < KEY_OUTCOMES.length) { e.preventDefault(); pickOutcome(KEY_OUTCOMES[i]); }
    else if (k === "s") { e.preventDefault(); skip(); }
    else if (k === "p") { e.preventDefault(); if (paused) resume(); else togglePause(); }
    else if (k === "d") { e.preventDefault(); dnc(); }
    else if (k === "b" && lead) { e.preventDefault(); openBooking(); }
    else if (k === "t" && lead) { e.preventDefault(); openTask(); }
    else if (k === "e") { e.preventDefault(); setConfirmEnd(true); }
    else if (k === "enter") {
      if (stage === "ready" && lead) { e.preventDefault(); resume(); }
      else if (stage === "countdown") { e.preventDefault(); goTo(pos + 1); }
    }
  };
  useEffect(() => {
    const h = (e: KeyboardEvent) => keys.current(e);
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, []);

  // ── Render ──
  if (error) return <EmptyState title="Couldn't open this session" description={error} className="h-full" action={<Link href="/dialer"><Button>Back to Power Dialer</Button></Link>} />;
  if (!session) return <div className="flex h-full items-center justify-center"><Spinner /></div>;

  const liveStats = computeStats(calls, { thresholdSec: session.conversation_threshold_sec, durationSec: (now - new Date(session.started_at).getTime()) / 1000 });
  const from = fromFor(lead);

  if (stage === "ended" && summary) {
    return (
      <Page>
        <PageHeader icon={Zap} title={`Session summary · ${session.name ?? "Dialing session"}`} actions={<>
          <Link href="/cold-calling"><Button size="sm">Cold calling dashboard</Button></Link>
          <Link href="/dialer"><Button size="sm" variant="primary">New session</Button></Link>
        </>} />
        <PageBody className="p-4">
          <p className="mb-3 text-xs text-fg-3">
            <Time value={session.started_at} format="datetime" /> · {session.from_mode === "local" ? "Local presence" : `From ${lineLabel(session.from_number)}`} · {leads.length} leads in queue
          </p>
          <SessionSummary stats={summary} />
        </PageBody>
      </Page>
    );
  }

  const outcomeChosen = lastOutcome ?? p.meta?.disposition ?? p.wrapup?.disposition;
  const nextLead = leads[pos + 1];
  const links = lead ? leadLinks(lead) : null;

  return (
    <Page>
      <PageHeader icon={Zap} title={session.name ?? "Dialing session"} actions={<>
        <StatusLine />
        <span className="mx-1 h-4 w-px bg-border" />
        <label className="hidden items-center gap-1.5 text-xs text-fg-3 lg:flex" title="Time between calls after you pick an outcome">
          Next call
          <Select value={session.advance_delay_sec} onChange={(e) => changeDelay(Number(e.target.value))} className="h-7 w-auto text-xs">
            {!ADVANCE_DELAYS.some((d) => d.value === session.advance_delay_sec) && <option value={session.advance_delay_sec}>{session.advance_delay_sec} sec</option>}
            {ADVANCE_DELAYS.map((d) => <option key={d.value} value={d.value}>{d.label}</option>)}
          </Select>
        </label>
        <Button size="sm" icon={paused ? Play : Pause} onClick={paused ? resume : togglePause}>{paused ? "Resume" : "Pause"}</Button>
        <Button size="sm" icon={SkipForward} onClick={skip} disabled={live || stage === "done"}>Skip</Button>
        <Button size="sm" icon={ArrowLeftRight} onClick={() => setSwitchingList(true)} disabled={live} title={live ? "Hang up first" : "Dial a different lead list"}>Switch list</Button>
        <Button size="sm" variant="danger" icon={Square} onClick={() => setConfirmEnd(true)}>End</Button>
      </>}>
        <Tag>{Math.min(pos + 1, leads.length)} / {leads.length}</Tag>
      </PageHeader>
      <PageBody className="flex flex-col gap-2 p-3 md:overflow-hidden">
        {/* Session stats, one line */}
        <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 text-xs text-fg-3">
          {([
            ["Dials", liveStats.dials], ["Connects", liveStats.connects], ["Conversations", liveStats.conversations],
            ["Talk", fmtSecs(liveStats.talkSec)], ["Booked", liveStats.appointments], ["Session", fmtSecs(liveStats.durationSec)],
          ] as const).map(([k, v]) => <span key={k}>{k} <b className="font-semibold tabular-nums text-fg">{v}</b></span>)}
        </div>

        {stage === "done" || !lead ? (
          <Card>
            <EmptyState icon={Zap} title="That's the whole list" description={`Every lead in this session has been dialed or skipped.${held ? ` ${held} lead${held === 1 ? " was" : "s were"} held for calling hours and stay in the list to call later.` : ""} End the session to save your summary.`}
              action={<Button variant="primary" loading={ending} onClick={end}>End session &amp; see summary</Button>} />
          </Card>
        ) : (
          <div className="grid min-h-0 flex-1 gap-3 md:grid-rows-[minmax(0,1fr)] md:grid-cols-[minmax(0,1fr)_minmax(320px,380px)] xl:grid-cols-[minmax(0,1fr)_380px_220px]">
            {/* ── Left: who you're calling ── */}
            <div className="min-h-0 space-y-3 md:overflow-y-auto md:pr-1">
              <Card>
                <div className="flex flex-wrap items-center gap-2">
                  <Link href={`/contacts/${lead.id}`} target="_blank" className="text-lg font-semibold leading-tight hover:underline">{lead.name}</Link>
                  <Button size="xs" variant="ghost" onClick={() => setEditing(true)}>Edit</Button>
                  <Tag className="capitalize">{lead.status}</Tag>
                  {lead.doNotContact && <Tag color="red">DNC</Tag>}
                  {lead.phoneBad && <Tag color="red">Bad number</Tag>}
                  {lead.lastOutcome && <Tag color="purple">Last: {dispositionLabel(lead.lastOutcome)}</Tag>}
                  <HealthMeter health={lead.health} label className="ml-1" />
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-fg-2">
                  {(lead.company || lead.title) && <span className="inline-flex items-center gap-1"><Building2 className="size-3.5 text-fg-3" />{[lead.title, lead.company].filter(Boolean).join(" · ")}</span>}
                  <span className="inline-flex items-center gap-1 tabular-nums"><Phone className="size-3.5 text-fg-3" />{fmtPhone(lead.phone)}</span>
                  {lead.email && <span className="text-fg-3">{lead.email}</span>}
                  {links?.website && <a href={links.website} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-accent hover:underline"><Globe className="size-3.5" />{shortUrl(links.website).slice(0, 40)}</a>}
                  {links?.google && <a href={links.google} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-accent hover:underline"><Search className="size-3.5" />{links.googleIsListing ? "Google listing" : "Google"}</a>}
                </div>
                {(() => {
                  const w = callingWindow(lead.phone, settings.callingHours);
                  return <div className={cn("mt-1 text-xs", w.allowed ? "text-fg-3" : "text-warning")}>Their time: {w.localTime} ({w.city}){!w.allowed && ` — outside calling hours ${w.window}`}</div>;
                })()}
                <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-fg-3">
                  <span className="inline-flex items-center gap-1.5">
                    From
                    <CallerSelect value={session.from_mode === "local" ? "local" : session.from_number ?? "local"} onChange={changeCaller}
                      lines={lines} defaultLine={defaultLine} healthOf={(l) => lineHealth.find((h) => h.line === l)?.score} className="h-7 w-auto max-w-56 text-xs" />
                    {from && <span className="font-medium text-fg">{session.from_mode === "local" ? `→ ${lineLabel(from)}` : ""}</span>}
                    {from && <HealthMeter health={lineHealth.find((h) => h.line === from)} />}
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    Folder
                    <Select value={lead.folderId ?? folders.find((f) => f.system_key === "new")?.id ?? ""} className="h-7 w-auto text-xs"
                      onChange={async (e) => {
                        const fid = e.target.value;
                        const r = await moveToFolderAction([lead.id], fid);
                        if (!r.ok) return toast.error(r.error);
                        setLeads((ls) => ls.map((x) => (x.id === lead.id ? { ...x, folderId: fid } : x)));
                        reloadFolders();
                      }}>
                      {folders.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
                    </Select>
                  </span>
                  {live && <span className="text-fg-4">(number changes apply from the next call)</span>}
                </div>
                {lead.notes && <p className="mt-2 whitespace-pre-wrap rounded-md bg-bg-2 px-2 py-1.5 text-[13px] text-fg-2">{lead.notes}</p>}
                <LeadDetails details={lead.details} />
              </Card>

              <Card title="History">
                {!history ? <Spinner /> : !history.calls.length && !history.activities.length ? <p className="text-xs text-fg-3">No previous calls or activity.</p> : (
                  <ul className="space-y-1.5 text-[13px]">
                    {history.calls.map((c) => (
                      <li key={c.id} className="flex gap-2">
                        <Phone className="mt-0.5 size-3.5 shrink-0 text-fg-3" />
                        <span className="flex-1">{c.direction === "inbound" ? "Inbound" : "Outbound"} call · {fmtDuration(c.duration_sec)}{c.disposition && <> · <b className="font-medium">{dispositionLabel(c.disposition)}</b></>}{c.notes && <span className="text-fg-3"> — {c.notes}</span>}</span>
                        <Time value={c.started_at} className="text-xs text-fg-4" />
                      </li>
                    ))}
                    {history.activities.map((a) => (
                      <li key={a.id} className="flex gap-2">
                        <ChevronRight className="mt-0.5 size-3.5 shrink-0 text-fg-4" />
                        <span className="flex-1">{a.title}{a.body && <span className="text-fg-3"> — {a.body.slice(0, 140)}</span>}</span>
                        <Time value={a.created_at} className="text-xs text-fg-4" />
                      </li>
                    ))}
                  </ul>
                )}
              </Card>
            </div>

            {/* ── Middle: the call. Main button always at the top. ── */}
            <div className="flex min-h-0 flex-col rounded-lg border border-border bg-bg">
              <div className="shrink-0 space-y-2 border-b border-border-light p-3">
                <div className="flex items-center gap-2 text-xs text-fg-3">
                  <CallStatus stage={stage} paused={paused} countdown={countdown} />
                  {live && <span className="tabular-nums text-fg-2">
                    {p.phase === "active" || p.phase === "held" ? fmtDuration(Math.round((p.now - (p.meta?.answeredAt ?? p.now)) / 1000)) : p.phase === "ringing" ? "Ringing…" : "Connecting…"}
                  </span>}
                  {stage === "wrapup" && <span>Call ended — pick an outcome</span>}
                  {nextLead && <span className="ml-auto truncate xl:hidden" title="Next lead">Next: <b className="font-medium text-fg-2">{nextLead.name}</b></span>}
                </div>
                {live && (
                  <div className="flex items-center gap-1.5">
                    <Button size="sm" icon={p.muted ? MicOff : Mic} onClick={p.toggleMute} disabled={p.phase !== "active" && p.phase !== "held"}>{p.muted ? "Unmute" : "Mute"}</Button>
                    {vm?.url && <Button size="sm" icon={Voicemail} disabled={p.phase !== "active"} onClick={() => pickOutcome("voicemail")} title={`Play “${vm.name}” into the call, then hang up`}>Drop VM</Button>}
                    <Button variant="danger" icon={PhoneOff} className="ml-auto" onClick={p.hangup}>Hang up</Button>
                  </div>
                )}
                {stage === "ready" && (<>
                  {waitMsg && <p className="rounded-md border border-warning/40 bg-warning/10 px-2.5 py-2 text-[13px] text-fg">{waitMsg}</p>}
                  <Button variant="primary" icon={Phone} className="w-full bg-success hover:bg-success hover:opacity-90" onClick={resume}>
                    {calls.length ? "Resume dialing" : "Start dialing"}{from ? ` from ${fmtPhone(from)}` : ""} <Kbd>Enter</Kbd>
                  </Button>
                </>)}
                {stage === "countdown" && (
                  <Button variant="primary" className="w-full" icon={ChevronRight} onClick={() => goTo(pos + 1)}>Dial next lead now <Kbd>Enter</Kbd></Button>
                )}
                {stage === "callback" && (
                  <div className="flex flex-wrap items-end gap-2 rounded-md bg-bg-2 p-2">
                    <label className="text-xs text-fg-3">Call back at
                      <Input type="datetime-local" value={callbackAt} onChange={(e) => setCallbackAt(e.target.value)} className="mt-1 h-8 w-auto" />
                    </label>
                    <Button size="sm" variant="primary" icon={CalendarClock} onClick={saveCallback}>Create task &amp; continue</Button>
                    <Button size="sm" variant="ghost" onClick={() => { setCountdown(session.advance_delay_sec); setStage("countdown"); }}>No task</Button>
                  </div>
                )}
              </div>

              <div className="min-h-0 flex-1 space-y-2.5 p-3 md:overflow-y-auto">
                <div className="grid grid-cols-2 gap-1.5">
                  {DISPOSITIONS.map((d, i) => {
                    const chosen = outcomeChosen === d.value && stage !== "ready";
                    return (
                      <button key={d.value} onClick={() => pickOutcome(d.value)} disabled={stage === "ready"}
                        className={cn("flex h-8 items-center justify-between rounded-md border px-2.5 text-[13px] cursor-pointer disabled:cursor-not-allowed disabled:opacity-40",
                          chosen ? (d.value === "bad_number" ? "border-danger bg-danger text-white" : "border-fg bg-fg text-bg") : "border-border bg-bg-2 hover:bg-hover")}>
                        <span className="truncate">{d.value === "voicemail" && vm?.url && live ? "Drop VM & hang up" : d.label}</span>
                        <Kbd>{i + 1}</Kbd>
                      </button>
                    );
                  })}
                </div>
                <div className="grid grid-cols-3 gap-1.5">
                  <Button size="sm" icon={CalendarCheck} onClick={openBooking} title="Book a meeting in Google Calendar">Book <Kbd>B</Kbd></Button>
                  <Button size="sm" icon={ListTodo} onClick={openTask} title="Create a task for this lead">Task <Kbd>T</Kbd></Button>
                  <Button size="sm" icon={Ban} onClick={dnc} className="hover:text-danger" title="Do Not Contact">DNC <Kbd>D</Kbd></Button>
                </div>
                <Textarea value={notes} onChange={(e) => { setNotes(e.target.value); if (stage === "countdown") setPaused(true); }}
                  placeholder="Call notes — typing pauses the countdown" className="min-h-16" />
                <div className="flex items-center gap-2 text-[11px] text-fg-3">
                  <Flame className="size-3 shrink-0 text-accent" />
                  <span>Notes, Interested or Call back → Warm with a follow-up.</span>
                  <button onClick={addWarm} disabled={warming} className="ml-auto inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 font-medium text-accent hover:bg-hover cursor-pointer disabled:opacity-50">
                    <Flame className="size-3" /> Add to Warm
                  </button>
                </div>
                <div className="flex items-center gap-1.5">
                  <Select value={templateId} onChange={(e) => setTemplateId(e.target.value)} className="h-8 min-w-0 flex-1 text-xs">
                    <option value="">Follow-up template…</option>
                    {templates.filter((t) => t.channel === "email" ? !!lead.email : !!lead.phone && !lead.smsOptOut).map((t) => <option key={t.id} value={t.id}>{t.channel === "sms" ? "SMS" : "Email"} · {t.name}</option>)}
                  </Select>
                  <Button size="sm" icon={Send} loading={sending} disabled={!templateId} onClick={sendTemplate}>Send</Button>
                </div>
              </div>
            </div>

            {/* ── Right: queue (wide screens) ── */}
            <div className="hidden min-h-0 flex-col rounded-lg border border-border xl:flex">
              <div className="shrink-0 border-b border-border-light px-3 py-2 text-xs font-medium">Up next</div>
              <ul className="min-h-0 flex-1 overflow-y-auto">
                {leads.slice(pos + 1, pos + 15).map((l, i) => (
                  <li key={l.id} className="flex items-center gap-2 border-b border-border-light px-3 py-1.5 text-[13px] last:border-0">
                    <span className="w-5 text-xs text-fg-4 tabular-nums">{pos + i + 2}</span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5"><span className="truncate font-medium">{l.name}</span><HealthMeter health={l.health} /></div>
                      <div className="truncate text-xs text-fg-3">{[l.company, fmtPhone(l.phone)].filter(Boolean).join(" · ")}</div>
                    </div>
                  </li>
                ))}
                {pos + 1 >= leads.length && <li className="px-3 py-3 text-xs text-fg-3">This is the last lead.</li>}
              </ul>
              <div className="shrink-0 border-t border-border-light px-3 py-2 text-[11px] leading-relaxed text-fg-4">
                <Kbd>1</Kbd>–<Kbd>6</Kbd> outcome · <Kbd>B</Kbd> book · <Kbd>T</Kbd> task · <Kbd>S</Kbd> skip · <Kbd>P</Kbd> pause · <Kbd>D</Kbd> DNC · <Kbd>E</Kbd> end · <Kbd>Enter</Kbd> start/next
              </div>
            </div>
          </div>
        )}
      </PageBody>

      {tasking && lead && <TaskDialog lead={lead} note={notes} onClose={() => setTasking(false)} />}

      {booking && lead && (
        <GoogleBookDialog lead={lead} notes={notes || lead.notes} onClose={() => setBooking(false)} onBooked={onBooked} />
      )}
      {switchingList && (
        <SwitchListDialog currentListId={session.list_id} initialCaller={session.from_mode === "local" ? "local" : session.from_number ?? "local"}
          lines={lines} defaultLine={defaultLine} onClose={() => setSwitchingList(false)} onSwitch={switchList} />
      )}
      {editing && lead && (
        <EditLeadDialog lead={lead} sessionId={id} onClose={() => setEditing(false)}
          onSaved={(patch) => setLeads((ls) => ls.map((x) => (x.id === lead.id ? { ...x, ...patch } : x)))} />
      )}
      <Dialog open={confirmEnd} onOpenChange={setConfirmEnd} size="sm" title="End this session?"
        description={live ? "The current call will be hung up." : "You'll see the session summary next."}
        footer={<><Button onClick={() => setConfirmEnd(false)}>Keep dialing</Button><Button variant="danger" loading={ending} onClick={end}>End session</Button></>} />
    </Page>
  );
}

function CallStatus({ stage, paused, countdown }: { stage: Stage; paused: boolean; countdown: number }) {
  if (stage === "dialing") return <Tag color="green"><Loader2 className="mr-1 inline size-3 animate-spin" />On call</Tag>;
  if (stage === "wrapup") return <Tag color="yellow">Wrap-up</Tag>;
  if (stage === "callback") return <Tag color="yellow">Schedule call back</Tag>;
  if (stage === "countdown") return paused ? <Tag color="gray">Paused</Tag> : <Tag color="blue">Next in {countdown}s</Tag>;
  if (paused) return <Tag color="gray">Paused</Tag>;
  return null;
}

/** Link target for a value that looks like a URL or bare domain, else null. */
function asUrl(v: string): string | null {
  if (/^https?:\/\/\S+$/i.test(v)) return v;
  if (/^(www\.)?[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}(\/\S*)?$/i.test(v)) return `https://${v}`;
  return null;
}

/** Everything else from the lead list CSV, so you know who you're calling. */
function LeadDetails({ details }: { details: Record<string, string> }) {
  const entries = Object.entries(details ?? {}).filter(([k]) => !/^(website|web_site|url|site|google_listing|google_business_url|place_id)$/i.test(k));
  if (!entries.length) return null;
  return (
    <div className="mt-2 rounded-md border border-border-light px-2.5 py-2">
      <div className="mb-1 text-[11px] font-medium uppercase tracking-wide text-fg-4">Lead info</div>
      <dl className="grid grid-cols-1 gap-x-4 gap-y-1 text-[13px] sm:grid-cols-2">
        {entries.map(([k, v]) => {
          const url = asUrl(v);
          const long = v.length > 80;
          return (
            <div key={k} className={cn("flex min-w-0 gap-2", long && "sm:col-span-2")}>
              <dt className="shrink-0 text-fg-3">{prettyKey(k)}</dt>
              <dd className={cn("min-w-0 text-fg", long ? "whitespace-pre-wrap" : "truncate")} title={v}>
                {url ? <a href={url} target="_blank" rel="noreferrer" className="text-accent hover:underline">{v.replace(/^https?:\/\//, "").slice(0, 60)}</a> : v}
              </dd>
            </div>
          );
        })}
      </dl>
    </div>
  );
}

/** Pick another lead list (and caller ID) to keep dialing on. */
function SwitchListDialog({ currentListId, initialCaller, lines, defaultLine, onClose, onSwitch }: {
  currentListId: string | null; initialCaller: CallerChoice; lines: string[]; defaultLine: string | null;
  onClose: () => void; onSwitch: (listId: string, caller: CallerChoice) => Promise<unknown>;
}) {
  const [lists, setLists] = useState<{ id: string; name: string }[] | null>(null);
  const [listId, setListId] = useState("");
  const [caller, setCaller] = useState<CallerChoice>(initialCaller);
  const phones = useListPhones(listId || null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    createClient().from("lead_lists").select("id, name").is("archived_at", null).order("created_at", { ascending: false })
      .then(({ data }) => setLists((data ?? []).filter((l) => l.id !== currentListId)));
  }, [currentListId]);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} size="sm" title="Switch lead list"
      description="Ends this session (your stats are saved) and starts dialing the list you pick."
      footer={<><Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" icon={Play} loading={busy} disabled={!listId}
          onClick={async () => { setBusy(true); await onSwitch(listId, caller); setBusy(false); }}>Switch &amp; start</Button></>}>
      <div className="space-y-3">
        <label className="block text-xs text-fg-3">Lead list
          {!lists ? <div className="py-2"><Spinner /></div> : (
            <Select autoFocus value={listId} onChange={(e) => { setListId(e.target.value); setCaller("local"); }} className="mt-1">
              <option value="">Pick a list…</option>
              {lists.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
            </Select>
          )}
        </label>
        <label className="block text-xs text-fg-3">Call from
          <CallerSelect value={caller} onChange={setCaller} lines={lines} defaultLine={defaultLine} className="mt-1" />
        </label>
        <CallerBanner choice={caller} defaultLine={defaultLine} />
        {caller === "local" && <LineMix phones={phones} lines={lines} defaultLine={defaultLine} className="px-1" />}
      </div>
    </Dialog>
  );
}

/** Make any task for this lead without leaving the dialer. */
function TaskDialog({ lead, note, onClose }: { lead: SessionLead; note: string; onClose: () => void }) {
  const [title, setTitle] = useState(`Follow up with ${lead.company || lead.name}`);
  const [due, setDue] = useState(tomorrowAt10());
  const [priority, setPriority] = useState<"low" | "medium" | "high" | "urgent">("medium");
  const [desc, setDesc] = useState(note);
  const [saving, setSaving] = useState(false);
  const save = async () => {
    setSaving(true);
    const r = await createLeadTaskAction({ contactId: lead.id, title, dueAt: due ? new Date(due).toISOString() : null, priority, note: desc });
    setSaving(false);
    if (!r.ok) return toast.error(r.error);
    toast.success("Task created");
    onClose();
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} size="sm" title={`Task for ${lead.name}`}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" icon={ListTodo} loading={saving} onClick={save}>Create task</Button></>}>
      <div className="space-y-3">
        <label className="block text-xs text-fg-3">What
          <Input autoFocus value={title} onChange={(e) => setTitle(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") save(); }} className="mt-1" />
        </label>
        <div className="grid grid-cols-[1fr_auto] gap-2">
          <label className="block text-xs text-fg-3">Due
            <Input type="datetime-local" value={due} onChange={(e) => setDue(e.target.value)} className="mt-1" />
          </label>
          <label className="block text-xs text-fg-3">Priority
            <Select value={priority} onChange={(e) => setPriority(e.target.value as typeof priority)} className="mt-1">
              <option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option><option value="urgent">Urgent</option>
            </Select>
          </label>
        </div>
        <label className="block text-xs text-fg-3">Notes
          <Textarea value={desc} onChange={(e) => setDesc(e.target.value)} rows={3} className="mt-1" />
        </label>
      </div>
    </Dialog>
  );
}
