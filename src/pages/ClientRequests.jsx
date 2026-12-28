import { useCallback, useEffect, useMemo, useState } from "react";
import { requestsChanged } from "@/lib/useNewRequestCount";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { ArrowUpRight, Copy, FilePlus2, MessageCircle, Search } from "lucide-react";
import { db } from "@/lib/dataClient";
import { useAuth } from "@/lib/AuthContext";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/components/ui/use-toast";
import { currencyLabel, formatCurrency as formatAmount } from "@/lib/format";
import RequestAttachments from "@/components/requests/RequestAttachments";
import { sourceLabel } from "@/lib/requestLinks";
import {
  ANSWER_WAYS, TABS, answerWayLabel, clientRequestService, closeRequest, copyText, deliveryWhatsappText,
  intakeMarks, intakeMode, planUsage, portalLabel, quoteWhatsappText, requestTab, saveIntake, startRequestWork,
} from "@/lib/clientRequests";

const money = (amount, currency) => (amount === null || amount === undefined || amount === "" ? "Not set" : formatAmount(amount, currency || "INR"));
const fieldClass = "h-11 w-full rounded-md border bg-background px-3 text-sm";

function Chip({ children, tone = "slate" }) {
  const tones = {
    slate: "bg-slate-100 text-slate-800 dark:bg-slate-800 dark:text-slate-100",
    amber: "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-100",
    green: "bg-emerald-50 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-100",
  };
  return <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${tones[tone]}`}>{children}</span>;
}

/** What the client said, entered by us: never shown as if the client pressed a button. */
function EnteredByUs({ entry, what }) {
  if (!entry) return null;
  const when = entry.entered_at ? new Date(entry.entered_at).toLocaleString() : "";
  return (
    <p className="mt-2 text-xs text-muted-foreground">
      {what} on {answerWayLabel(entry.via)} · entered by {entry.entered_by_name || "an admin"}{when ? ` on ${when}` : ""}{entry.note ? ` · "${entry.note}"` : ""}
    </p>
  );
}

const countWords = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;

export default function ClientRequests() {
  const { user } = useAuth();
  const isAdmin = user?.role === "admin";
  const { toast } = useToast();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const [loading, setLoading] = useState(true);
  const [data, setData] = useState({ requests: [], clients: [], users: [], tasks: [], intakes: [], projects: [], comments: [], portal: {} });
  const [tab, setTab] = useState("new");
  const [search, setSearch] = useState("");
  const [clientFilter, setClientFilter] = useState("");
  const [busy, setBusy] = useState("");
  // Dialogs: { kind, job }.
  const [dialog, setDialog] = useState(null);

  const load = useCallback(async () => {
    setLoading(true);
    const settle = (promise) => promise.then((value) => value, () => null);
    const [requests, clients, users, tasks, intakes, projects, comments, portal] = await Promise.all([
      settle(db.entities.JobRequest.list("-created_date", 1000)),
      settle(db.entities.Client.list("company_name", 1000)),
      settle(db.entities.User.list("full_name", 500)),
      settle(db.entities.Task.list("-created_date", 2000)),
      isAdmin ? settle(db.entities.RequestIntake.list("-created_date", 2000)) : Promise.resolve([]),
      settle(db.entities.Project.list("name", 1000)),
      settle(db.entities.RequestComment.list("created_date", 2000)),
      isAdmin ? settle(clientRequestService.portalStatuses()) : Promise.resolve({}),
    ]);
    if (requests === null) toast({ title: "Could not load client requests", description: "Please retry.", variant: "destructive" });
    setData({
      requests: requests || [], clients: clients || [], users: users || [],
      tasks: (tasks || []).filter((task) => task.job_request_id), intakes: intakes || [],
      projects: projects || [], comments: comments || [], portal: portal || {},
    });
    setLoading(false);
  }, [isAdmin, toast]);

  useEffect(() => { load(); }, [load]);

  const clientsById = useMemo(() => Object.fromEntries(data.clients.map((client) => [client.id, client])), [data.clients]);
  const intakeById = useMemo(() => Object.fromEntries(data.intakes.map((intake) => [intake.id, intake])), [data.intakes]);
  const taskByJob = useMemo(() => Object.fromEntries(data.tasks.map((task) => [task.job_request_id, task])), [data.tasks]);
  const shown = data.requests.filter((job) => requestTab(job));
  const counts = Object.fromEntries(TABS.map(({ value }) => [value, shown.filter((job) => requestTab(job) === value).length]));

  const term = search.trim().toLowerCase();
  const visible = shown.filter((job) => requestTab(job) === tab
    && (!clientFilter || job.client_id === clientFilter)
    && (!term || [job.title, job.description, clientsById[job.client_id]?.company_name].some((text) => String(text || "").toLowerCase().includes(term))));

  // ?request=<id> (notifications, Dashboard, old /projects links): show that request.
  const focusId = searchParams.get("request") || "";
  const [focused, setFocused] = useState("");
  const [focusMissing, setFocusMissing] = useState(false);
  useEffect(() => {
    if (!focusId || loading) return;
    const job = shown.find((item) => item.id === focusId);
    setFocused(job ? focusId : "");
    setFocusMissing(!job);
    if (job) {
      setTab(requestTab(job));
      setClientFilter("");
      setSearch("");
      window.requestAnimationFrame(() => document.getElementById(`request-${focusId}`)?.scrollIntoView?.({ block: "center", behavior: "smooth" }));
    }
    setSearchParams((current) => { const next = new URLSearchParams(current); next.delete("request"); return next; }, { replace: true });
  }, [focusId, loading]);

  const run = async (key, action, done) => {
    setBusy(key);
    try {
      await action();
      requestsChanged();
      if (done) toast({ title: done });
      setDialog(null);
      await load();
    } catch (error) {
      toast({ title: "Could not save", description: error.message || "Please retry.", variant: "destructive" });
    } finally {
      setBusy("");
    }
  };

  const copy = async (text, what) => {
    try {
      await copyText(text);
      toast({ title: `${what} copied`, description: "Paste it into WhatsApp." });
    } catch {
      toast({ title: "Could not copy", description: "Select the text and copy it yourself.", variant: "destructive" });
    }
  };

  const createProject = (job) => run(`project-${job.id}`, async () => {
    const existing = await db.entities.Project.filter({ customer_job_id: job.id });
    const project = existing.items?.[0] || await db.entities.Project.create({
      name: job.title,
      client_id: job.client_id,
      status: "planning",
      budget: job.quote_amount || job.budget_amount || undefined,
      currency: job.currency || clientsById[job.client_id]?.currency || undefined,
      start_date: "",
      end_date: job.deadline || "",
      description: job.description || "",
      customer_job_id: job.id,
    });
    await db.entities.JobRequest.update(job.id, { project_id: project.id, project_created_at: new Date().toISOString() });
    await saveIntake(job, { outcome: "project", project_id: project.id });
  }, "Project created");

  const actions = (job) => {
    const intake = intakeById[job.id];
    const task = taskByJob[job.id];
    const client = clientsById[job.client_id];
    const buttons = [];
    const add = (key, label, onClick, variant = "outline") => buttons.push(<Button key={key} type="button" size="sm" variant={variant} onClick={onClick} disabled={Boolean(busy)}>{label}</Button>);
    const status = job.status;
    if (!isAdmin) {
      if (["submitted", "quote_declined"].includes(status)) add("quote", status === "submitted" ? "Prepare quote" : "Revise quote", () => setDialog({ kind: "quote", job }), "default");
      if (task) buttons.push(<Link key="task" to={`/tasks?task=${task.id}`} className="inline-flex h-9 items-center gap-1 rounded-md border px-3 text-sm hover:bg-muted">Open task <ArrowUpRight className="h-4 w-4" aria-hidden="true" /></Link>);
      return buttons;
    }
    if (status === "submitted" && !task) {
      const quoteFirst = intakeMode(client) === "quote" || intake?.outcome === "quote_first";
      if (quoteFirst) add("quote", "Prepare quote", () => setDialog({ kind: "quote", job }), "default");
      add("task", "Create task", () => navigate(`/tasks?fromRequest=${job.id}`), quoteFirst ? "outline" : "default");
      add("project", "Add to project", () => setDialog({ kind: "project", job }));
      add("post", "Create content post", () => navigate(`/content-calendar?fromRequest=${job.id}`));
      if (!quoteFirst) add("quote", "Prepare quote", () => setDialog({ kind: "quote", job }));
      add("notnow", "Not now", () => setDialog({ kind: "notnow", job }));
    }
    if (status === "quoted" && job.quote_decision !== "accepted") {
      add("accepted", "Client accepted", () => setDialog({ kind: "answer", job, accept: true }), "default");
      add("declined", "Client declined", () => setDialog({ kind: "answer", job, accept: false }));
      add("copyquote", "Copy quote for WhatsApp", () => copy(quoteWhatsappText(job), "Quote"));
    }
    if (status === "quote_declined") {
      add("revise", "Revise quote", () => setDialog({ kind: "quote", job }), "default");
      add("close", "Close as Not taken up", () => setDialog({ kind: "notnow", job }));
    }
    if (status === "quoted" && job.quote_decision === "accepted" && !job.project_id && !task) {
      add("task", "Create task", () => navigate(`/tasks?fromRequest=${job.id}`), "default");
      add("project", "Create project", () => createProject(job));
    }
    if (task) buttons.push(<Link key="task" to={`/tasks?task=${task.id}`} className="inline-flex h-9 items-center gap-1 rounded-md border px-3 text-sm hover:bg-muted">Open task <ArrowUpRight className="h-4 w-4" aria-hidden="true" /></Link>);
    if (job.project_id) buttons.push(<Link key="projects" to="/projects" className="inline-flex h-9 items-center gap-1 rounded-md border px-3 text-sm hover:bg-muted">Open projects <ArrowUpRight className="h-4 w-4" aria-hidden="true" /></Link>);
    return buttons;
  };

  const planFor = (client) => (isAdmin && client ? planUsage(client, data.intakes) : null);
  const clientPlans = isAdmin ? data.clients.map((client) => ({ client, plan: planFor(client) })).filter((item) => item.plan) : [];

  return (
    <div className="mx-auto max-w-5xl p-4 md:p-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Client requests</h1>
          <p className="mt-1 text-sm text-muted-foreground">Work your clients send by the request link, WhatsApp or the portal.</p>
        </div>
        <Button type="button" variant="outline" size="sm" onClick={load} disabled={loading}>{loading ? "Refreshing…" : "Refresh"}</Button>
      </div>

      {clientPlans.length > 0 && (
        <ul aria-label="Jobs included each month" className="mt-4 flex flex-wrap gap-2 text-sm">
          {clientPlans.map(({ client, plan }) => (
            <li key={client.id} className={`rounded-md border px-3 py-1.5 ${plan.full ? "border-amber-300 bg-amber-50 text-amber-900 dark:bg-amber-950/40 dark:text-amber-100" : ""}`}>{client.company_name}: {plan.label}</li>
          ))}
        </ul>
      )}

      <div role="tablist" aria-label="Requests" className="mt-4 flex gap-1 overflow-x-auto border-b pb-px">
        {TABS.map(({ value, label }) => (
          <button key={value} type="button" role="tab" aria-selected={tab === value} onClick={() => setTab(value)}
            className={`min-h-11 shrink-0 rounded-t-md px-3 text-sm ${tab === value ? "border-b-2 border-primary font-semibold" : "text-muted-foreground"}`}>
            {label} <span className="ml-1 rounded-full bg-muted px-1.5 text-xs">{counts[value] || 0}</span>
          </button>
        ))}
      </div>

      <div className="mt-3 grid gap-2 sm:grid-cols-[1fr_220px]">
        <label className="relative block">
          <span className="sr-only">Search requests</span>
          <Search className="pointer-events-none absolute left-3 top-3.5 h-4 w-4 text-muted-foreground" aria-hidden="true" />
          <Input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search by title, message or client" className="h-11 pl-9" />
        </label>
        <select aria-label="Client" className={fieldClass} value={clientFilter} onChange={(event) => setClientFilter(event.target.value)}>
          <option value="">All clients</option>
          {data.clients.map((client) => <option key={client.id} value={client.id}>{client.company_name}</option>)}
        </select>
      </div>

      {focusMissing && <p role="status" className="mt-3 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200">You no longer have access to that request, or it was removed.</p>}

      {loading ? (
        <p className="py-10 text-center text-sm text-muted-foreground" role="status">Loading client requests…</p>
      ) : visible.length ? (
        <div className="mt-4 grid gap-3">
          {visible.map((job) => {
            const client = clientsById[job.client_id];
            const intake = intakeById[job.id];
            const task = taskByJob[job.id];
            const marks = isAdmin ? intakeMarks(intake, task) : [];
            const files = job.attachments || [];
            const voiceCount = files.filter((file) => file.voice_note || String(file.content_type || "").startsWith("audio/")).length;
            const comments = data.comments.filter((comment) => comment.job_id === job.id);
            const plan = planFor(client);
            const noPortal = isAdmin && data.portal[job.client_id] !== "active";
            const readyToDeliver = isAdmin && task?.status === "done" && !["delivered", "completed", "reviewed"].includes(job.status);
            return (
              <article key={job.id} id={`request-${job.id}`} aria-current={focused === job.id ? "true" : undefined} aria-label={job.title}
                className={`min-w-0 rounded-lg border bg-card p-4 ${focused === job.id ? "ring-2 ring-primary" : ""}`}>
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="min-w-0 break-words font-semibold">{job.title}</h2>
                  {sourceLabel(job) && <Chip tone="green">{sourceLabel(job)}</Chip>}
                  {marks.map((mark) => <Chip key={mark} tone="amber">{mark}</Chip>)}
                </div>
                <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-sm sm:grid-cols-4">
                  <div className="min-w-0"><dt className="text-xs text-muted-foreground">Client</dt><dd className="truncate">{client?.company_name || "Client"}</dd></div>
                  <div><dt className="text-xs text-muted-foreground">Needed by</dt><dd>{job.deadline ? new Date(`${job.deadline.slice(0, 10)}T00:00:00`).toLocaleDateString() : "No date"}</dd></div>
                  <div><dt className="text-xs text-muted-foreground">Budget</dt><dd>{money(job.budget_amount, job.currency)}</dd></div>
                  <div><dt className="text-xs text-muted-foreground">Files</dt><dd>{countWords(files.length - voiceCount, "file")}, {countWords(voiceCount, "voice note")}</dd></div>
                </dl>
                {isAdmin && <p className="mt-1 text-xs text-muted-foreground">{portalLabel(data.portal[job.client_id])}{plan ? ` · ${plan.label}` : ""}{job.quote_amount != null && job.quote_amount !== "" ? ` · Quote ${money(job.quote_amount, job.currency)}` : ""}</p>}
                {job.description && <p className="mt-3 whitespace-pre-wrap break-words text-sm text-foreground/80">{job.description}</p>}
                <RequestAttachments files={files} />
                {job.quote_decision === "declined" && job.quote_decline_reason && isAdmin && <p className="mt-2 text-sm text-amber-800 dark:text-amber-200">Why they declined: {job.quote_decline_reason}</p>}
                {isAdmin && <EnteredByUs entry={intake?.quote_answer} what={intake?.quote_answer?.accepted ? "Client accepted" : "Client declined"} />}
                {isAdmin && <EnteredByUs entry={intake?.delivered_outside} what="Delivered" />}
                {isAdmin && intake?.not_now_reason && <p className="mt-2 text-xs text-muted-foreground">Not now: {intake.not_now_reason}</p>}

                {readyToDeliver && (
                  <div className="mt-3 rounded-md border border-emerald-300 bg-emerald-50 p-3 text-sm dark:border-emerald-800 dark:bg-emerald-950/40" role="status">
                    <p className="font-medium">The task is done. Deliver to the client?</p>
                    <div className="mt-2 flex flex-wrap gap-2">
                      {noPortal
                        ? <Button type="button" size="sm" onClick={() => setDialog({ kind: "deliver", job })}>Deliver</Button>
                        : <>
                          <Link to={`/tasks?task=${task.id}`} className="inline-flex h-9 items-center rounded-md bg-primary px-3 text-sm text-primary-foreground">Deliver in the portal</Link>
                          <Button type="button" size="sm" variant="outline" onClick={() => setDialog({ kind: "deliver", job, portal: true })}>Already sent on WhatsApp</Button>
                        </>}
                    </div>
                  </div>
                )}

                <div className="mt-3 flex flex-wrap gap-2">{actions(job)}</div>
                {isAdmin && task && (
                  <label className="mt-3 flex min-h-11 items-center gap-2 text-sm">
                    <input type="checkbox" className="h-4 w-4" checked={intake?.extra === true} disabled={Boolean(busy)}
                      onChange={(event) => run(`extra-${job.id}`, () => saveIntake(job, { extra: event.target.checked }))} />
                    Extra, not in the plan
                  </label>
                )}
                <Comments job={job} comments={comments} isAdmin={isAdmin} onSaved={load} />
              </article>
            );
          })}
        </div>
      ) : <p className="py-10 text-center text-sm text-muted-foreground">No requests here.</p>}

      <QuoteDialog dialog={dialog} close={() => setDialog(null)} busy={busy} run={run} />
      <AnswerDialog dialog={dialog} close={() => setDialog(null)} busy={busy} run={run} />
      <NotNowDialog dialog={dialog} close={() => setDialog(null)} busy={busy} run={run} />
      <ProjectDialog dialog={dialog} close={() => setDialog(null)} busy={busy} run={run} projects={data.projects} />
      <DeliverDialog dialog={dialog} close={() => setDialog(null)} busy={busy} run={run} copy={copy} />
    </div>
  );
}

function Comments({ job, comments, isAdmin, onSaved }) {
  const { toast } = useToast();
  const [text, setText] = useState("");
  const [saving, setSaving] = useState(false);
  if (!comments.length && !isAdmin) return null;
  const send = async (event) => {
    event.preventDefault();
    if (!text.trim()) return;
    setSaving(true);
    try {
      await clientRequestService.addComment(job.id, text);
      setText("");
      await onSaved();
    } catch (error) {
      toast({ title: "Could not send the reply", description: error.message || "Please retry.", variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };
  return (
    <section aria-label={`Comments on ${job.title}`} className="mt-3 border-t pt-3">
      {comments.length > 0 && (
        <ul className="space-y-2 text-sm">
          {comments.map((comment) => (
            <li key={comment.id} className="break-words"><span className="font-medium">{comment.author_role === "customer" ? comment.author_name || "Client" : "Our team"}:</span> {comment.body}</li>
          ))}
        </ul>
      )}
      {isAdmin && job.created_by && (
        <form onSubmit={send} className="mt-2 flex gap-2">
          <label className="sr-only" htmlFor={`reply-${job.id}`}>Reply to the client</label>
          <Input id={`reply-${job.id}`} value={text} onChange={(event) => setText(event.target.value)} placeholder="Reply to the client (they see this)" className="h-11" maxLength={2000} />
          <Button type="submit" variant="outline" disabled={saving || !text.trim()}><MessageCircle className="mr-1 h-4 w-4" aria-hidden="true" />{saving ? "Sending…" : "Reply"}</Button>
        </form>
      )}
    </section>
  );
}

function QuoteDialog({ dialog, close, busy, run }) {
  const job = dialog?.kind === "quote" ? dialog.job : null;
  const [amount, setAmount] = useState("");
  const [notes, setNotes] = useState("");
  useEffect(() => { if (job) { setAmount(job.quote_amount ?? ""); setNotes(job.quote_notes || ""); } }, [job?.id]);
  const send = (event) => {
    event.preventDefault();
    const value = Number(amount);
    if (!Number.isFinite(value) || value <= 0) return;
    run(`quote-${job.id}`, () => db.entities.JobRequest.update(job.id, {
      status: "quoted", quote_amount: value, quote_notes: notes.trim(), quote_decision: "pending", quote_sent_at: new Date().toISOString(),
    }), "Quote saved. Copy it for WhatsApp, or the client sees it in the portal.");
  };
  return (
    <Dialog open={Boolean(job)} onOpenChange={(open) => { if (!open) close(); }}>
      <DialogContent>
        <DialogHeader><DialogTitle>Prepare quote</DialogTitle></DialogHeader>
        {job && (
          <form onSubmit={send} className="space-y-4">
            <p className="text-sm text-muted-foreground">{job.title}</p>
            <div className="space-y-2">
              <Label htmlFor="quote-amount">Quote amount ({currencyLabel(job.currency || "INR")})</Label>
              <Input id="quote-amount" type="number" min="0.01" step="0.01" value={amount} onChange={(event) => setAmount(event.target.value)} required />
            </div>
            <div className="space-y-2">
              <Label htmlFor="quote-notes">What is included (the client sees this)</Label>
              <Textarea id="quote-notes" value={notes} onChange={(event) => setNotes(event.target.value)} maxLength={5000} rows={5} />
            </div>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={close}>Cancel</Button>
              <Button type="submit" disabled={Boolean(busy)}>{busy ? "Saving…" : "Save quote"}</Button>
            </div>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

function AnswerDialog({ dialog, close, busy, run }) {
  const job = dialog?.kind === "answer" ? dialog.job : null;
  const accept = Boolean(dialog?.accept);
  const [via, setVia] = useState("whatsapp");
  const [note, setNote] = useState("");
  useEffect(() => { if (job) { setVia("whatsapp"); setNote(""); } }, [job?.id, accept]);
  return (
    <Dialog open={Boolean(job)} onOpenChange={(open) => { if (!open) close(); }}>
      <DialogContent>
        <DialogHeader><DialogTitle>{accept ? "Client accepted the quote" : "Client declined the quote"}</DialogTitle></DialogHeader>
        {job && (
          <form className="space-y-4" onSubmit={(event) => { event.preventDefault(); run(`answer-${job.id}`, () => clientRequestService.recordQuoteAnswer(job.id, accept, via, note), accept ? "Saved: the client accepted" : "Saved: the client declined"); }}>
            <p className="text-sm text-muted-foreground">{job.title}. This is saved as entered by you, with the date.</p>
            <div className="space-y-2">
              <Label htmlFor="answer-via">How did they answer?</Label>
              <select id="answer-via" className={fieldClass} value={via} onChange={(event) => setVia(event.target.value)}>
                {ANSWER_WAYS.map((way) => <option key={way.value} value={way.value}>{way.label}</option>)}
              </select>
            </div>
            <div className="space-y-2">
              <Label htmlFor="answer-note">Note (optional)</Label>
              <Textarea id="answer-note" value={note} onChange={(event) => setNote(event.target.value)} maxLength={1000} rows={3} />
            </div>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={close}>Cancel</Button>
              <Button type="submit" disabled={Boolean(busy)}>{busy ? "Saving…" : "Save"}</Button>
            </div>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

function NotNowDialog({ dialog, close, busy, run }) {
  const job = dialog?.kind === "notnow" ? dialog.job : null;
  const [reason, setReason] = useState("");
  useEffect(() => { if (job) setReason(""); }, [job?.id]);
  return (
    <Dialog open={Boolean(job)} onOpenChange={(open) => { if (!open) close(); }}>
      <DialogContent>
        <DialogHeader><DialogTitle>Not now</DialogTitle></DialogHeader>
        {job && (
          <form className="space-y-4" onSubmit={(event) => { event.preventDefault(); if (reason.trim()) run(`close-${job.id}`, () => closeRequest(job, reason), "Moved to Closed"); }}>
            <p className="text-sm text-muted-foreground">{job.title}. The client sees "Not taken up". Your reason stays with us.</p>
            <div className="space-y-2">
              <Label htmlFor="notnow-reason">Reason</Label>
              <Textarea id="notnow-reason" value={reason} onChange={(event) => setReason(event.target.value)} maxLength={1000} rows={3} required />
            </div>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={close}>Cancel</Button>
              <Button type="submit" disabled={Boolean(busy) || !reason.trim()}>{busy ? "Saving…" : "Close request"}</Button>
            </div>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

function ProjectDialog({ dialog, close, busy, run, projects }) {
  const job = dialog?.kind === "project" ? dialog.job : null;
  const choices = projects.filter((project) => project.client_id === job?.client_id);
  const [projectId, setProjectId] = useState("");
  useEffect(() => { if (job) setProjectId(""); }, [job?.id]);
  return (
    <Dialog open={Boolean(job)} onOpenChange={(open) => { if (!open) close(); }}>
      <DialogContent>
        <DialogHeader><DialogTitle>Add to project</DialogTitle></DialogHeader>
        {job && (
          <form className="space-y-4" onSubmit={(event) => { event.preventDefault(); if (projectId) run(`addproject-${job.id}`, () => startRequestWork(job, { outcome: "project", project_id: projectId }), "Added to the project"); }}>
            {choices.length ? (
              <div className="space-y-2">
                <Label htmlFor="request-project">Project</Label>
                <select id="request-project" className={fieldClass} value={projectId} onChange={(event) => setProjectId(event.target.value)} required>
                  <option value="">Choose a project</option>
                  {choices.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
                </select>
              </div>
            ) : <p className="text-sm text-muted-foreground">This client has no projects yet. <Link to="/projects" className="underline">Make one in Projects</Link>.</p>}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={close}>Cancel</Button>
              <Button type="submit" disabled={Boolean(busy) || !projectId}><FilePlus2 className="mr-1 h-4 w-4" aria-hidden="true" />Add</Button>
            </div>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

function DeliverDialog({ dialog, close, busy, run, copy }) {
  const job = dialog?.kind === "deliver" ? dialog.job : null;
  const portal = Boolean(dialog?.portal);
  const [via, setVia] = useState("whatsapp");
  const [note, setNote] = useState("");
  useEffect(() => { if (job) { setVia("whatsapp"); setNote(""); } }, [job?.id]);
  const message = job ? deliveryWhatsappText(job, note) : "";
  return (
    <Dialog open={Boolean(job)} onOpenChange={(open) => { if (!open) close(); }}>
      <DialogContent>
        <DialogHeader><DialogTitle>Deliver to the client</DialogTitle></DialogHeader>
        {job && (
          <form className="space-y-4" onSubmit={(event) => { event.preventDefault(); run(`deliver-${job.id}`, () => clientRequestService.markDelivered(job.id, via, note), "Marked as delivered"); }}>
            <p className="text-sm text-muted-foreground">{portal
              ? "You already gave the work to the client outside the portal. Mark it as delivered so the request is closed; nothing is sent to the portal."
              : "This client has no portal. Send the work yourself, then mark it as delivered."}</p>
            <div className="space-y-2">
              <Label htmlFor="deliver-note">Message (optional)</Label>
              <Textarea id="deliver-note" value={note} onChange={(event) => setNote(event.target.value)} maxLength={1000} rows={2} />
            </div>
            <pre className="whitespace-pre-wrap break-words rounded-md bg-muted p-3 text-sm" aria-label="WhatsApp message">{message}</pre>
            <Button type="button" variant="outline" onClick={() => copy(message, "Message")}><Copy className="mr-1 h-4 w-4" aria-hidden="true" />Copy message for WhatsApp</Button>
            <div className="space-y-2">
              <Label htmlFor="deliver-via">How did you send it?</Label>
              <select id="deliver-via" className={fieldClass} value={via} onChange={(event) => setVia(event.target.value)}>
                {ANSWER_WAYS.map((way) => <option key={way.value} value={way.value}>{way.label}</option>)}
              </select>
            </div>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={close}>Cancel</Button>
              <Button type="submit" disabled={Boolean(busy)}>{busy ? "Saving…" : "Mark as delivered"}</Button>
            </div>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
