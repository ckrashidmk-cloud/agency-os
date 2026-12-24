import React, { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { db } from "@/lib/dataClient";
import { useLookups } from "@/hooks/useLookups";
import PageHeader from "@/components/PageHeader";
import { StatusBadge } from "@/components/Badges";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/components/ui/use-toast";
import { confirmAction } from "@/components/ConfirmDialog";
import { CardGridSkeleton, LoadErrorPanel } from "@/components/LoadingState";
import { AlertTriangle, BellRing, Eye, FileText, Plus, Send, Trash2 } from "lucide-react";
import { formatCurrency, formatDate } from "@/lib/format";
import { recordCurrency } from "@/lib/money";
import { localDateString } from "@/lib/income";
import { effectiveStatus, isRealProposal, needsFollowUp, proposalValue } from "@/lib/proposals";
import { readProposal } from "@/lib/recordFields";
import RowActions from "@/components/RowActions";

const FILTERS = [
  { key: "all", label: "All" },
  { key: "follow_up", label: "Needs follow-up" },
  { key: "expired", label: "Expired" },
];

export default function Proposals() {
  const lookups = useLookups();
  const navigate = useNavigate();
  const { toast } = useToast();
  const [searchParams, setSearchParams] = useSearchParams();
  const [records, setRecords] = useState([]);
  const [loaded, setLoaded] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [sendingId, setSendingId] = useState("");

  const filter = FILTERS.some((item) => item.key === searchParams.get("filter")) ? searchParams.get("filter") : "all";
  const setFilter = (key) => setSearchParams((params) => {
    const next = new URLSearchParams(params);
    if (key === "all") next.delete("filter"); else next.set("filter", key);
    return next;
  }, { replace: true });

  const load = async () => {
    setLoading(true);
    setLoadError("");
    try {
      const rows = await db.entities.Proposal.list("-created_date", 500);
      setRecords((rows || []).map(readProposal));
      setLoaded(true);
    } catch (error) {
      console.error("Proposals load failed:", error);
      setLoadError(error.message || "Proposals could not be loaded.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, []);

  const today = localDateString();
  const proposals = useMemo(() => records.filter(isRealProposal), [records]);
  const templates = useMemo(() => records.filter((record) => !isRealProposal(record)), [records]);
  const followUps = proposals.filter((proposal) => needsFollowUp(proposal, today));
  const expired = proposals.filter((proposal) => effectiveStatus(proposal, today) === "expired");
  const counts = { all: proposals.length, follow_up: followUps.length, expired: expired.length };
  const shown = filter === "follow_up" ? followUps : filter === "expired" ? expired : proposals;

  const markAsSent = async (proposal) => {
    setSendingId(proposal.id);
    try {
      await db.entities.Proposal.update(proposal.id, { status: "sent", sent_date: today });
      toast({ title: "Marked as sent", description: `${proposal.proposal_number || proposal.title}, sent on ${formatDate(today)}.` });
      await load();
    } catch (error) {
      toast({ title: "Could not mark as sent", description: error.message || "Please try again.", variant: "destructive" });
    } finally {
      setSendingId("");
    }
  };

  const deleteTemplate = async (template) => {
    if (!(await confirmAction({
      title: `Delete the template “${template.title || "Untitled"}”?`,
      description: "Proposals made from it are not changed.",
      confirmLabel: "Delete template",
      destructive: true,
    }))) return;
    try {
      await db.entities.Proposal.delete(template.id);
      await load();
    } catch (error) {
      toast({ title: "Could not delete the template", description: error.message || "Please try again.", variant: "destructive" });
    }
  };

  return (
    <div>
      <PageHeader
        title="Proposals"
        description="Build proposals, follow them up and convert approved ones to projects"
        action={(
          <div className="flex flex-wrap gap-2">
            {templates.length > 0 && (
              <Select onValueChange={(templateId) => navigate(`/proposals/new?template=${encodeURIComponent(templateId)}`)}>
                <SelectTrigger className="w-48" aria-label="New from template"><SelectValue placeholder="New from template" /></SelectTrigger>
                <SelectContent>{templates.map((template) => <SelectItem key={template.id} value={template.id}>{template.title || "Untitled template"}</SelectItem>)}</SelectContent>
              </Select>
            )}
            <Button asChild><Link to="/proposals/new"><Plus className="mr-2 h-4 w-4" /> New Proposal</Link></Button>
          </div>
        )}
      />

      {!loaded && loadError ? (
        <LoadErrorPanel what="proposals" onRetry={load} retrying={loading} />
      ) : !loaded ? (
        <CardGridSkeleton label="Loading proposals" />
      ) : <>
        <div role="group" aria-label="Show proposals" className="mb-4 flex flex-wrap gap-2">
          {FILTERS.map((item) => (
            <Button key={item.key} type="button" size="sm" variant={filter === item.key ? "default" : "outline"} aria-pressed={filter === item.key} onClick={() => setFilter(item.key)}>
              {item.key === "follow_up" && <BellRing className="mr-1 h-3.5 w-3.5" aria-hidden="true" />}
              {item.key === "expired" && <AlertTriangle className="mr-1 h-3.5 w-3.5" aria-hidden="true" />}
              {item.label} ({counts[item.key]})
            </Button>
          ))}
        </div>

        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {shown.map((proposal) => {
            const status = effectiveStatus(proposal, today);
            const followUp = needsFollowUp(proposal, today);
            return (
              <div key={proposal.id} className="flex flex-col rounded-xl border p-5">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-primary/10">
                    <FileText className="h-5 w-5 text-primary" aria-hidden="true" />
                  </div>
                  <StatusBadge status={status} />
                </div>
                <p className="mt-3 text-xs font-medium text-muted-foreground">{proposal.proposal_number || "Not numbered yet"}</p>
                <h3 className="font-heading font-semibold">
                  <Link to={`/proposals/${proposal.id}`} className="hover:text-primary hover:underline">{proposal.title || "Untitled proposal"}</Link>
                </h3>
                <p className="text-sm text-muted-foreground">{lookups.clientMap[proposal.client_id]?.company_name || (proposal.lead_id ? "From a lead (no client yet)" : "—")}</p>
                <div className="mt-3 flex items-center justify-between gap-2">
                  <span className="font-heading text-lg font-bold">{formatCurrency(proposalValue(proposal), recordCurrency(proposal))}</span>
                  <span className="text-xs text-muted-foreground">{proposal.valid_until ? `Valid until ${formatDate(proposal.valid_until)}` : formatDate(proposal.issue_date || proposal.created_date)}</span>
                </div>
                {status === "expired" && <p className="mt-2 text-xs font-medium text-amber-800 dark:text-amber-300">Expired on {formatDate(proposal.valid_until)}</p>}
                {followUp && <p className="mt-2 text-xs font-medium text-amber-800 dark:text-amber-300">Follow up: due {formatDate(proposal.follow_up_date)}</p>}
                {proposal.sent_date && status === "sent" && !followUp && <p className="mt-2 text-xs text-muted-foreground">Sent on {formatDate(proposal.sent_date)}</p>}
                <RowActions
                  className="mt-4 justify-start"
                  name={proposal.title || "proposal"}
                  {...(proposal.status === "draft" && status !== "expired"
                    ? {
                      main: { label: sendingId === proposal.id ? "Sending…" : "Mark as sent", onClick: () => markAsSent(proposal), icon: Send, disabled: sendingId === proposal.id },
                      items: [{ label: "Open", to: `/proposals/${proposal.id}`, icon: Eye }],
                    }
                    : { main: { label: status === "converted" ? "View" : "Open", to: `/proposals/${proposal.id}`, icon: Eye }, items: [] })}
                />
              </div>
            );
          })}
          {shown.length === 0 && (
            <p className="col-span-full py-12 text-center text-sm text-muted-foreground">
              {filter === "follow_up" ? "No proposals need a follow-up today." : filter === "expired" ? "No expired proposals." : "No proposals yet"}
            </p>
          )}
        </div>

        {templates.length > 0 && (
          <section aria-labelledby="proposal-templates" className="mt-8">
            <h2 id="proposal-templates" className="mb-3 font-heading text-sm font-semibold">Templates ({templates.length})</h2>
            <ul className="divide-y rounded-xl border">
              {templates.map((template) => (
                <li key={template.id} className="flex items-center justify-between gap-2 px-4 py-2 text-sm">
                  <Link to={`/proposals/${template.id}`} className="font-medium hover:underline">{template.title || "Untitled template"}</Link>
                  <div className="flex gap-1">
                    <Button asChild size="sm" variant="ghost"><Link to={`/proposals/new?template=${encodeURIComponent(template.id)}`}>Use</Link></Button>
                    <Button size="icon" variant="ghost" onClick={() => deleteTemplate(template)} aria-label={`Delete template ${template.title || ""}`.trim()}>
                      <Trash2 className="h-4 w-4 text-rose-700 dark:text-rose-400" />
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        )}
      </>}
    </div>
  );
}
