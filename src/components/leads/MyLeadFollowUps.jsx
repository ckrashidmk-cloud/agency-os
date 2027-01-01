import React, { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Zap } from "lucide-react";
import { Button } from "@/components/ui/button";
import { db } from "@/lib/dataClient";
import { formatDate, todayISO } from "@/lib/format";
import { useMigrationReady } from "@/hooks/useMigrationReady";
import { useWorkspaceSettings } from "@/lib/WorkspaceSettingsContext";
import { LEADS_MIGRATION, followUpsDue, leadName } from "@/lib/leads";
import QuickAddLead from "@/components/leads/QuickAddLead";

/** My Day: your own lead follow-ups due today or overdue, and Quick add. */
export default function MyLeadFollowUps({ user, services = [] }) {
  const userId = user?.id;
  const { isModuleEnabled } = useWorkspaceSettings();
  const ready = useMigrationReady(user, LEADS_MIGRATION).state === "ready";
  const enabled = ready && isModuleEnabled("leads");
  const [leads, setLeads] = useState(undefined);
  const [failed, setFailed] = useState(false);
  const [quickOpen, setQuickOpen] = useState(false);

  const load = useCallback(async () => {
    try {
      setLeads(await db.entities.Lead.list("-created_date", 5000));
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);
  useEffect(() => { if (enabled) load(); }, [enabled, load]);
  if (!enabled) return null;

  const today = todayISO();
  const due = followUpsDue(leads || [], { today, userId, onlyMine: true });
  const rows = [...due.overdue, ...due.today];

  return (
    <section className="mb-6 rounded-xl border p-4" aria-labelledby="my-leads-heading">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="my-leads-heading" className="font-heading text-lg font-semibold">Lead follow-ups</h2>
        <Button variant="outline" className="h-11 md:h-9" onClick={() => setQuickOpen(true)}><Zap className="mr-1 h-4 w-4" aria-hidden="true" />Quick add lead</Button>
      </div>
      {failed ? (
        <p role="alert" className="mt-2 text-sm text-destructive">Your leads could not be loaded. <Button variant="link" className="h-auto p-0" onClick={load}>Try again</Button></p>
      ) : leads === undefined ? (
        <p role="status" className="mt-2 text-sm text-muted-foreground">Checking…</p>
      ) : rows.length === 0 ? (
        <p className="mt-2 text-sm text-muted-foreground">No follow-ups due.</p>
      ) : (
        <ul className="mt-2 space-y-1" aria-label="Lead follow-ups due">
          {rows.map((lead) => (
            <li key={lead.id}>
              <Link to={`/leads?lead=${lead.id}`} className="flex min-h-11 items-center justify-between gap-2 rounded-lg px-2 hover:bg-muted/50 md:min-h-9">
                <span className="font-medium">{leadName(lead)}{lead.service ? <span className="font-normal text-muted-foreground"> · {lead.service}</span> : null}</span>
                <span className={lead.next_follow_up < today ? "text-sm font-medium text-destructive" : "text-sm text-amber-800 dark:text-amber-300"}>{lead.next_follow_up < today ? `Overdue: ${formatDate(lead.next_follow_up)}` : "Today"}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      <QuickAddLead open={quickOpen} onOpenChange={setQuickOpen} userId={userId} services={services} onSaved={load} />
    </section>
  );
}
