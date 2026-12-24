import React, { useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { LayoutGrid, List, Plus, Zap } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { db } from "@/lib/dataClient";
import { useAuth } from "@/lib/AuthContext";
import { useLookups } from "@/hooks/useLookups";
import { useMigrationReady } from "@/hooks/useMigrationReady";
import { NotReadyPanel } from "@/pages/RecurringInvoices";
import { loadSettled } from "@/lib/loadSettled";
import LoadFailureBanner from "@/components/LoadFailureBanner";
import { ListSkeleton, LoadErrorPanel } from "@/components/LoadingState";
import RowActions, { rowOpener } from "@/components/RowActions";
import { confirmAction } from "@/components/ConfirmDialog";
import { useToast } from "@/components/ui/use-toast";
import { cn } from "@/lib/utils";
import { formatCurrency, formatDate, todayISO } from "@/lib/format";
import {
  LEADS_MIGRATION, SOURCES, STAGES, canSeeValue, followUpsDue, leadName, leadStage, sourceLabel, stageLabel,
} from "@/lib/leads";
import { deleteLead, setLeadStage } from "@/lib/leadActions";
import QuickAddLead from "@/components/leads/QuickAddLead";
import LeadDialog from "@/components/leads/LeadDialog";
import LeadPanel from "@/components/leads/LeadPanel";
import LostReasonDialog from "@/components/leads/LostReasonDialog";

export const LEAD_VIEW_KEY = "agency-os.leads.view";
const readView = () => {
  try { return window.localStorage.getItem(LEAD_VIEW_KEY) === "list" ? "list" : "board"; } catch { return "board"; }
};

export default function Leads() {
  const { user } = useAuth();
  const isAdmin = user?.role === "admin";
  const migration = useMigrationReady(user?.id, LEADS_MIGRATION);
  if (migration.state !== "ready") {
    return (
      <div className="p-4 md:p-6">
        <h1 className="font-heading text-2xl font-bold">Leads</h1>
        <NotReadyPanel state={migration.state} onRecheck={migration.recheck} migration={LEADS_MIGRATION} what="Leads" />
      </div>
    );
  }
  return <LeadsPage user={user} isAdmin={isAdmin} />;
}

function LeadsPage({ user, isAdmin }) {
  const { toast } = useToast();
  const lookups = useLookups();
  const [searchParams, setSearchParams] = useSearchParams();
  const [data, setData] = useState({ leads: [], values: [], loaded: false, leadsFailed: false, failed: [] });
  const [retrying, setRetrying] = useState(false);
  const [view, setViewState] = useState(readView);
  const [search, setSearch] = useState("");
  const [stage, setStage] = useState(() => (STAGES.some((item) => item.id === searchParams.get("stage")) ? searchParams.get("stage") : "all"));
  const [source, setSource] = useState("all");
  const [owner, setOwner] = useState(isAdmin ? "all" : "me");
  const [dueOnly, setDueOnly] = useState(searchParams.get("filter") === "follow_up");
  const [quickOpen, setQuickOpen] = useState(searchParams.get("add") === "1");
  const [editing, setEditing] = useState(null); // null: closed; {}: new; lead: edit
  const [lostFor, setLostFor] = useState(null);
  const openId = searchParams.get("lead") || "";
  const today = todayISO();

  const load = useCallback(async () => {
    const { values, failed } = await loadSettled({
      leads: { label: "Leads", load: () => db.entities.Lead.list("-created_date", 5000) },
      values: { label: "Lead values", load: () => db.entities.LeadValue.list("-created_date", 5000) },
    });
    setData((current) => ({
      leads: values.leads ?? current.leads,
      values: values.values ?? current.values,
      loaded: true,
      leadsFailed: !values.leads && !current.leads.length,
      failed,
    }));
  }, []);
  useEffect(() => { load(); }, [load]);
  const retry = async () => { setRetrying(true); try { await load(); } finally { setRetrying(false); } };

  const setView = (next) => {
    setViewState(next);
    try { window.localStorage.setItem(LEAD_VIEW_KEY, next); } catch { /* not remembered in private mode */ }
  };
  const valueOf = useMemo(() => new Map(data.values.map((value) => [value.lead_id || value.id, value])), [data.values]);
  const userName = (id) => lookups.userMap?.[id]?.full_name || (id === user.id ? "You" : "Team member");
  const mine = (lead) => lead.owner_id === user.id || (lead.helper_ids || []).includes(user.id);
  const due = followUpsDue(data.leads, { today, userId: user.id, isAdmin, onlyMine: owner === "me" });
  const dueIds = new Set([...due.today, ...due.overdue].map((lead) => lead.id));

  const shown = data.leads.filter((lead) => {
    if (stage !== "all" && leadStage(lead) !== stage) return false;
    if (source !== "all" && (lead.source || "other") !== source) return false;
    if (owner === "me" && !mine(lead)) return false;
    if (owner !== "all" && owner !== "me" && lead.owner_id !== owner) return false;
    if (dueOnly && !dueIds.has(lead.id)) return false;
    const text = search.trim().toLowerCase();
    return !text || [lead.name, lead.company, lead.phone, lead.whatsapp, lead.email, lead.service].some((field) => String(field || "").toLowerCase().includes(text));
  });

  const openLead = (lead) => setSearchParams((params) => { const next = new URLSearchParams(params); if (lead) next.set("lead", lead.id); else next.delete("lead"); return next; }, { replace: true });
  const current = data.leads.find((lead) => lead.id === openId) || null;

  const moveTo = async (lead, next) => {
    if (next === leadStage(lead)) return;
    if (next === "lost") { setLostFor(lead); return; }
    try {
      await setLeadStage(lead, next);
      toast({ title: `Moved to ${stageLabel(next)}`, description: leadName(lead) });
      await load();
    } catch (error) {
      toast({ title: "The lead could not be moved", description: error?.message, variant: "destructive" });
    }
  };

  const remove = async (lead) => {
    if (!(await confirmAction({ title: `Delete ${leadName(lead)}?`, description: "The lead, its value and its history are deleted. A client already made from it is kept.", confirmLabel: "Delete lead", destructive: true }))) return;
    try {
      await deleteLead(lead);
      if (openId === lead.id) openLead(null);
      await load();
    } catch (error) {
      toast({ title: "The lead could not be deleted", description: error?.message, variant: "destructive" });
    }
  };

  const valueText = (lead) => {
    if (!canSeeValue(lead, { isAdmin, userId: user.id })) return "";
    const value = valueOf.get(lead.id);
    return value?.amount != null && value.amount !== "" ? formatCurrency(value.amount, value.currency) : "";
  };
  const followUpText = (lead) => {
    if (!lead.next_follow_up || !["new", "contacted", "meeting", "proposal_sent"].includes(leadStage(lead))) return null;
    const late = lead.next_follow_up < today;
    const isToday = lead.next_follow_up === today;
    return <span className={cn("text-xs", late ? "font-medium text-destructive" : isToday ? "font-medium text-amber-800 dark:text-amber-300" : "text-muted-foreground")}>{late ? "Overdue: " : isToday ? "Today: " : "Follow up "}{formatDate(lead.next_follow_up)}</span>;
  };
  const actionsFor = (lead) => (
    <RowActions
      name={leadName(lead)}
      main={{ label: "Open", onClick: () => openLead(lead) }}
      items={[
        { label: "Edit", onSelect: () => setEditing(lead) },
        ...STAGES.filter((item) => item.id !== leadStage(lead)).map((item, index) => ({ key: `stage-${item.id}`, label: `Move to ${item.label}`, onSelect: () => moveTo(lead, item.id), separatorBefore: index === 0 })),
        isAdmin && { label: "Delete", onSelect: () => remove(lead), destructive: true, separatorBefore: true },
      ]}
    />
  );

  return (
    <div className="space-y-4 p-4 pb-24 md:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-heading text-2xl font-bold">Leads</h1>
          <p className="text-sm text-muted-foreground">{isAdmin ? "Every lead in the workspace." : "Leads you own or work on."}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" className="h-11 md:h-10" onClick={() => setEditing({})}><Plus className="mr-1 h-4 w-4" aria-hidden="true" />New lead</Button>
          <Button className="h-11 md:h-10" onClick={() => setQuickOpen(true)}><Zap className="mr-1 h-4 w-4" aria-hidden="true" />Quick add</Button>
        </div>
      </div>

      {data.failed.length > 0 && !data.leadsFailed && <LoadFailureBanner failed={data.failed} onRetry={retry} retrying={retrying} />}

      {!data.loaded ? <ListSkeleton label="Loading leads" /> : data.leadsFailed ? <LoadErrorPanel what="leads" onRetry={retry} retrying={retrying} /> : (
        <>
          {(due.today.length > 0 || due.overdue.length > 0) && (
            <section aria-label="Follow-ups due" className="rounded-xl border border-amber-300 bg-amber-50 p-3 dark:border-amber-800 dark:bg-amber-950/30">
              <h2 className="text-sm font-semibold">Follow-ups: {due.overdue.length} overdue, {due.today.length} today</h2>
              <ul className="mt-2 flex flex-wrap gap-2">
                {[...due.overdue, ...due.today].map((lead) => (
                  <li key={lead.id}>
                    <button type="button" onClick={() => openLead(lead)} className="min-h-11 rounded-full border bg-background px-3 text-sm hover:border-primary md:min-h-9">
                      {leadName(lead)} · <span className={lead.next_follow_up < today ? "text-destructive" : ""}>{formatDate(lead.next_follow_up)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <Input type="search" aria-label="Search leads" placeholder="Search name, phone, email…" className="h-11 w-full sm:w-64 md:h-10" value={search} onChange={(event) => setSearch(event.target.value)} />
            <Select value={stage} onValueChange={setStage}>
              <SelectTrigger aria-label="Stage" className="h-11 w-40 md:h-10"><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="all">All stages</SelectItem>{STAGES.map((item) => <SelectItem key={item.id} value={item.id}>{item.label}</SelectItem>)}</SelectContent>
            </Select>
            <Select value={source} onValueChange={setSource}>
              <SelectTrigger aria-label="Source" className="h-11 w-36 md:h-10"><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="all">All sources</SelectItem>{SOURCES.map((item) => <SelectItem key={item.id} value={item.id}>{item.label}</SelectItem>)}</SelectContent>
            </Select>
            <Select value={owner} onValueChange={setOwner}>
              <SelectTrigger aria-label="Owner" className="h-11 w-40 md:h-10"><SelectValue /></SelectTrigger>
              <SelectContent>
                {isAdmin && <SelectItem value="all">Everyone</SelectItem>}
                <SelectItem value="me">Mine</SelectItem>
                {isAdmin && (lookups.users || []).filter((item) => item.role !== "customer").map((item) => <SelectItem key={item.id} value={item.id}>{item.full_name || item.email}</SelectItem>)}
              </SelectContent>
            </Select>
            <Button variant={dueOnly ? "default" : "outline"} className="h-11 md:h-10" aria-pressed={dueOnly} onClick={() => setDueOnly((value) => !value)}>
              Follow-up due ({due.today.length + due.overdue.length})
            </Button>
            <div className="ml-auto flex rounded-lg border p-0.5" role="group" aria-label="View">
              <Button size="sm" variant={view === "board" ? "secondary" : "ghost"} className="h-10 md:h-8" aria-pressed={view === "board"} onClick={() => setView("board")}><LayoutGrid className="mr-1 h-4 w-4" aria-hidden="true" />Board</Button>
              <Button size="sm" variant={view === "list" ? "secondary" : "ghost"} className="h-10 md:h-8" aria-pressed={view === "list"} onClick={() => setView("list")}><List className="mr-1 h-4 w-4" aria-hidden="true" />List</Button>
            </div>
          </div>

          {data.leads.length === 0 ? (
            <div className="rounded-xl border p-8 text-center">
              <p className="font-medium">No leads yet</p>
              <p className="mt-1 text-sm text-muted-foreground">Use Quick add when someone calls or messages.</p>
            </div>
          ) : view === "board" ? (
            <div className="flex gap-3 overflow-x-auto pb-2" aria-label="Leads board">
              {STAGES.map((column) => {
                const inColumn = shown.filter((lead) => leadStage(lead) === column.id);
                return (
                  <section key={column.id} aria-label={column.label} className="w-72 shrink-0 rounded-xl bg-muted/40 p-2">
                    <h2 className="px-1 pb-2 text-sm font-semibold">{column.label} <span className="font-normal text-muted-foreground">{inColumn.length}</span></h2>
                    <ul className="space-y-2">
                      {inColumn.map((lead) => (
                        <li key={lead.id} className="cursor-pointer rounded-lg border bg-card p-3 shadow-sm hover:border-primary/50" onClick={rowOpener(() => openLead(lead))}>
                          <p className="font-medium">{leadName(lead)}</p>
                          {lead.company && lead.name && <p className="text-xs text-muted-foreground">{lead.company}</p>}
                          <p className="mt-1 text-xs text-muted-foreground">{[lead.service, sourceLabel(lead.source)].filter(Boolean).join(" · ")}</p>
                          {valueText(lead) && <p className="mt-1 text-sm font-medium">{valueText(lead)}</p>}
                          <div className="mt-1 flex items-center justify-between gap-2">{followUpText(lead) || <span />}{actionsFor(lead)}</div>
                        </li>
                      ))}
                    </ul>
                  </section>
                );
              })}
            </div>
          ) : (
            <div className="overflow-x-auto rounded-xl border">
              <table className="w-full min-w-[760px] text-sm">
                <thead className="bg-muted/50"><tr>{["Lead", "Service", "Source", "Stage", "Owner", "Value", "Follow-up", ""].map((heading, index) => <th key={heading || index} scope="col" className="px-3 py-2 text-left font-medium">{heading || <span className="sr-only">Actions</span>}</th>)}</tr></thead>
                <tbody>
                  {shown.map((lead) => (
                    <tr key={lead.id} className="cursor-pointer border-t hover:bg-muted/30" onClick={rowOpener(() => openLead(lead))}>
                      <td className="px-3 py-2"><span className="font-medium">{leadName(lead)}</span>{lead.phone && <span className="block text-xs text-muted-foreground">{lead.phone}</span>}</td>
                      <td className="px-3 py-2">{lead.service}</td>
                      <td className="px-3 py-2">{sourceLabel(lead.source)}</td>
                      <td className="px-3 py-2">{stageLabel(leadStage(lead))}</td>
                      <td className="px-3 py-2">{userName(lead.owner_id)}</td>
                      <td className="px-3 py-2">{valueText(lead)}</td>
                      <td className="px-3 py-2">{followUpText(lead)}</td>
                      <td className="px-3 py-2">{actionsFor(lead)}</td>
                    </tr>
                  ))}
                  {shown.length === 0 && <tr><td colSpan={8} className="px-3 py-6 text-center text-muted-foreground">No leads match these filters.</td></tr>}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}

      <Button className="fixed bottom-6 right-6 z-30 h-14 w-14 rounded-full shadow-lg md:hidden" aria-label="Quick add lead" onClick={() => setQuickOpen(true)}><Plus className="h-6 w-6" aria-hidden="true" /></Button>

      <QuickAddLead open={quickOpen} onOpenChange={setQuickOpen} userId={user.id} services={lookups.services || []} onSaved={(lead) => { toast({ title: "Lead added", description: leadName(lead) }); load(); }} />
      <LeadDialog
        open={Boolean(editing)}
        onOpenChange={(open) => !open && setEditing(null)}
        lead={editing?.id ? editing : null}
        value={editing?.id ? valueOf.get(editing.id) : null}
        isAdmin={isAdmin}
        userId={user.id}
        users={lookups.users || []}
        services={lookups.services || []}
        onSaved={(lead) => { toast({ title: "Lead saved", description: leadName(lead) }); load(); }}
      />
      <LeadPanel
        lead={current}
        value={current ? valueOf.get(current.id) : null}
        open={Boolean(current)}
        onOpenChange={(open) => !open && openLead(null)}
        isAdmin={isAdmin}
        userId={user.id}
        users={lookups.users || []}
        clients={lookups.clients || []}
        onEdit={() => setEditing(current)}
        onChanged={load}
      />
      <LostReasonDialog
        lead={lostFor}
        open={Boolean(lostFor)}
        onOpenChange={(open) => !open && setLostFor(null)}
        onConfirm={async (reason) => { await setLeadStage(lostFor, "lost", { lostReason: reason }); toast({ title: "Marked as lost", description: leadName(lostFor) }); await load(); }}
      />
    </div>
  );
}
