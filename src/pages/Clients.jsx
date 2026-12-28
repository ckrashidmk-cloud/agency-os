import { db } from "@/lib/dataClient";
import React, { useEffect, useState, useCallback } from "react";

import { useLookups } from "@/hooks/useLookups";
import { useAuth } from "@/lib/AuthContext";
import PageHeader from "@/components/PageHeader";
import ClientDialog from "@/components/clients/ClientDialog";
import { isOwnCompany, ownCompanyClient } from "@/lib/ownCompany";
import DeleteClientDialog from "@/components/clients/DeleteClientDialog";
import { StatusBadge } from "@/components/Badges";
import { clientRequestService, portalLabel } from "@/lib/clientRequests";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select, SelectTrigger, SelectValue, SelectContent, SelectItem,
} from "@/components/ui/select";
import {
  Plus, Search, Briefcase, Mail, Phone, MessageCircle, Wallet,
  Globe, Trash2, Building2, CalendarDays, ListPlus, Pencil,
} from "lucide-react";
import { useWorkspaceSettings } from "@/lib/WorkspaceSettingsContext";
import { mailHref, phoneHref, websiteHref, websiteLabel, whatsappHref } from "@/lib/contactLinks";
import { PLATFORM_MAP } from "@/components/content/platforms";
import { useToast } from "@/components/ui/use-toast";
import { formatCurrency } from "@/lib/format";
import { CardGridSkeleton, LoadErrorPanel } from "@/components/LoadingState";
import { Skeleton } from "@/components/ui/skeleton";
import RowActions from "@/components/RowActions";
import { StoredImage } from "@/components/StoredFile";
import { useClientRequestActions } from "@/components/requests/useClientRequestActions";



const BUDGET_LABELS = { none: "", monthly: "Monthly", project: "Project", hourly: "Hourly" };
// Clicks on these must not also open the client form behind them.
const stop = (event) => event.stopPropagation();

function ContactLink({ href, icon: Icon, label, children, external = false }) {
  const content = <><Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" /><span className="truncate">{children}</span></>;
  if (!href) return <p className="flex min-h-6 items-center gap-1.5">{content}</p>;
  return (
    <a
      href={href}
      onClick={stop}
      aria-label={label}
      {...(external ? { target: "_blank", rel: "noopener noreferrer" } : {})}
      className="flex min-h-6 max-w-full items-center gap-1.5 rounded hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-md:min-h-11"
    >
      {content}
    </a>
  );
}

export default function Clients() {
  const { toast } = useToast();
  const { user } = useAuth();
  // Only admins add clients (the database refuses staff).
  const isAdmin = user?.role === "admin";
  const lookups = useLookups();
  const { isModuleEnabled, settings } = useWorkspaceSettings();
  const [clients, setClients] = useState([]);
  const requestActions = useClientRequestActions({ isAdmin, userId: user?.id, clients, agencyName: settings?.workspace_name });
  const [loading, setLoading] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [deleting, setDeleting] = useState(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const list = await db.entities.Client.list("-created_date", 200);
      setClients(Array.isArray(list) ? list : []);
      setLoaded(true);
      setLoadError(false);
    } catch (e) {
      console.error("Clients load:", e);
      setLoadError(true);
    } finally { setLoading(false); }
  }, []);

  useEffect(() => { load(); }, [load]);

  // "No portal", "Invited" or "Portal active". No portal is normal, never a warning.
  const [portalStatuses, setPortalStatuses] = useState({});
  useEffect(() => {
    let active = true;
    clientRequestService.portalStatuses().then((value) => { if (active) setPortalStatuses(value || {}); }, () => {});
    return () => { active = false; };
  }, [clients.length]);

  const filtered = clients.filter(c => {
    const name = (c.company_name || c.name || "").toLowerCase();
    const contact = (c.contact_person || "").toLowerCase();
    const term = search.toLowerCase();
    if (term && !name.includes(term) && !contact.includes(term)) return false;
    if (statusFilter !== "all" && c.status !== statusFilter) return false;
    return true;
  });

  const openNew = () => { setEditing(null); setDialogOpen(true); };
  const openEdit = (c) => { setEditing(c); setDialogOpen(true); };

  const handleSave = async (formData) => {
    try {
      let saved;
      if (editing?.id) {
        saved = await db.entities.Client.update(editing.id, formData, { base: editing });
      } else {
        saved = await db.entities.Client.create(formData);
      }
      // Only one client is our own company: the mark moves to this one.
      if (formData.is_own_company === true) {
        const savedId = saved?.id || editing?.id || formData.id;
        for (const other of clients.filter((item) => isOwnCompany(item) && item.id !== savedId)) {
          await db.entities.Client.update(other.id, { is_own_company: false }, { base: other });
        }
      }
      await load();
      return saved;
    } catch (e) {
      console.error("Client save error:", e);
      throw e;
    }
  };

  const deleteClient = async (client) => {
    try {
      await db.entities.Client.delete(client.id);
      toast({ title: "Client deleted" });
      await load();
    } catch (err) {
      toast({ title: "Could not delete client", description: err.message || "Please retry.", variant: "destructive" });
      throw err;
    }
  };

  const markClientInactive = async (client) => {
    try {
      await db.entities.Client.update(client.id, { status: "inactive" });
      toast({ title: "Client marked inactive", description: "Its posts, plans, campaigns and other records are kept." });
      await load();
    } catch (err) {
      toast({ title: "Could not update client", description: err.message || "Please retry.", variant: "destructive" });
      throw err;
    }
  };

  const stats = {
    total: clients.length,
    active: clients.filter(c => c.status === "active").length,
    leads: clients.filter(c => c.status === "lead").length,
  };

  return (
    <div>
      <PageHeader
        title="Clients"
        description="Manage your client relationships"
        action={isAdmin ? (
          <Button onClick={openNew} className="gap-2">
            <Plus className="h-4 w-4" /> New Client
          </Button>
        ) : undefined}
      />

      {/* A refresh that fails after a good load keeps the cards and says so. */}
      {loaded && loadError && <LoadErrorPanel what="the latest clients" onRetry={load} retrying={loading} className="mb-4" />}

      {/* Quick stats: shown only once clients have loaded. */}
      {!loaded ? (
        loadError ? null : (
          <div className="mb-6 flex gap-4" role="status" aria-label="Loading client summary">
            {[0, 1, 2].map((index) => <Skeleton key={index} className="h-9 w-24 rounded-lg" />)}
          </div>
        )
      ) : (
      <div className="mb-6 flex gap-3 overflow-x-auto pb-1" role="group" aria-label="Client summary">
        <div className="shrink-0 rounded-lg border bg-card px-4 py-2 text-sm">
          <span className="text-muted-foreground">Total:</span> <span className="font-semibold">{stats.total}</span>
        </div>
        <div className="shrink-0 rounded-lg border bg-card px-4 py-2 text-sm">
          <span className="text-emerald-700 dark:text-emerald-400">Active:</span> <span className="font-semibold">{stats.active}</span>
        </div>
        <div className="shrink-0 rounded-lg border bg-card px-4 py-2 text-sm">
          <span className="text-blue-700 dark:text-blue-400">Leads:</span> <span className="font-semibold">{stats.leads}</span>
        </div>
      </div>
      )}

      {/* Filters */}
      <div className="mb-4 flex flex-col gap-3 sm:flex-row">
        <div className="relative flex-1 sm:max-w-xs">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input placeholder="Search clients…" value={search} onChange={e => setSearch(e.target.value)} className="pl-9" />
        </div>
        <Select value={statusFilter} onValueChange={setStatusFilter}>
          <SelectTrigger className="w-[140px]"><SelectValue placeholder="Status" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All statuses</SelectItem>
            <SelectItem value="lead">Lead</SelectItem>
            <SelectItem value="active">Active</SelectItem>
            <SelectItem value="inactive">Inactive</SelectItem>
            <SelectItem value="churned">Churned</SelectItem>
          </SelectContent>
        </Select>
      </div>

      {/* Client cards */}
      {!loaded && loadError ? (
        <LoadErrorPanel what="clients" onRetry={load} retrying={loading} />
      ) : !loaded ? (
        <CardGridSkeleton count={6} label="Loading clients" />
      ) : filtered.length === 0 && clients.length === 0 ? (
        <div className="flex flex-col items-center gap-4 rounded-xl border border-dashed py-20">
          <Building2 className="h-10 w-10 text-muted-foreground/40" />
          <div className="text-center">
            <p className="font-medium">No clients yet</p>
            <p className="text-sm text-muted-foreground">{isAdmin ? "Add your first client to get started" : "Clients assigned to you will appear here"}</p>
          </div>
          {isAdmin && <Button onClick={openNew} className="gap-2"><Plus className="h-4 w-4" />New Client</Button>}
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {filtered.map(c => {
            const projectCount = (lookups.projects || []).filter(p => p.client_id === c.id).length;
            const budgetLabel = BUDGET_LABELS[c.budget_type] ?? c.budget_type ?? "";
            const name = c.company_name || c.name || "Unnamed";
            return (
              <div
                key={c.id}
                className="group relative flex cursor-pointer flex-col rounded-xl border bg-card p-5 transition-shadow hover:shadow-md"
                onClick={() => openEdit(c)}
              >
                {/* Header */}
                <div className="flex items-start justify-between">
                  {/* White, padded box: logos keep their shape and stay visible in dark mode. */}
                  {c.logo_url
                    ? <StoredImage src={c.logo_url} alt={`${name} logo`} className="h-12 w-12 rounded-lg border bg-white object-contain p-1" />
                    : <div className="flex h-12 w-12 items-center justify-center rounded-lg bg-primary/10"><Briefcase className="h-5 w-5 text-primary" aria-hidden="true" /></div>}
                  <span className="flex flex-col items-end gap-1">
                    <StatusBadge status={c.status} />
                    {portalStatuses[c.id] && <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">{portalLabel(portalStatuses[c.id])}</span>}
                  </span>
                </div>

                {/* Name: also a button, so keyboard users can open the client */}
                <h3 className="mt-3 font-heading font-semibold">
                  <button type="button" onClick={(e) => { stop(e); openEdit(c); }} className="text-left hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded">
                    {name}
                  </button>
                </h3>
                {isOwnCompany(c) && <p className="mt-1 w-fit rounded-full bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary">Our own company</p>}
                {c.contact_person && (
                  <p className="text-sm text-muted-foreground">{c.contact_person}</p>
                )}

                {/* Industry badge */}
                {c.industry && (
                  <span className="mt-2 inline-block self-start rounded-full bg-primary/10 px-2.5 py-0.5 text-[11px] font-medium text-emerald-900 dark:text-primary">
                    {c.industry}
                  </span>
                )}

                {/* Contact info: each opens email, the phone, WhatsApp or the website */}
                <div className="mt-3 space-y-0.5 text-xs text-muted-foreground">
                  {c.email && <ContactLink href={mailHref(c.email)} icon={Mail} label={`Email ${name} at ${c.email}`}>{c.email}</ContactLink>}
                  {c.phone && <ContactLink href={phoneHref(c.phone)} icon={Phone} label={`Call ${name} on ${c.phone}`}>{c.phone}</ContactLink>}
                  {c.whatsapp_number && <ContactLink href={whatsappHref(c.whatsapp_number)} icon={MessageCircle} label={`WhatsApp ${name} on ${c.whatsapp_number} (opens in a new tab)`} external>{c.whatsapp_number}</ContactLink>}
                  {c.website && <ContactLink href={websiteHref(c.website)} icon={Globe} label={`Open ${name}'s website (opens in a new tab)`} external>{websiteLabel(c.website)}</ContactLink>}
                  {c.account_manager_id && <p>Account manager: {lookups.userMap[c.account_manager_id]?.full_name || lookups.userMap[c.account_manager_id]?.email || "Assigned"}</p>}
                </div>
                <div className="mt-3 flex flex-wrap gap-1.5">
                  {Number(c.monthly_content_target) > 0 && <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] text-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-100">{c.monthly_content_target} posts / month</span>}
                  {(Array.isArray(c.supported_platforms) ? c.supported_platforms : []).map((platform) => (
                    <span key={platform} className="rounded-full border border-border px-2 py-0.5 text-[10px] text-muted-foreground">{PLATFORM_MAP[platform]?.label || platform}</span>
                  ))}
                </div>

                {/* Actions: one main button and a "More actions" menu */}
                <RowActions
                  className="mt-3 justify-start"
                  name={name}
                  main={isModuleEnabled("tasks")
                    ? { label: "New task", to: `/tasks?new=1&client=${encodeURIComponent(c.id)}`, icon: ListPlus }
                    : { label: "Edit", onClick: () => openEdit(c), icon: Pencil }}
                  items={[
                    isModuleEnabled("tasks") && { label: "Edit", onSelect: () => openEdit(c), icon: Pencil },
                    isModuleEnabled("content-calendar") && { label: "Open calendar", to: `/content-calendar?client=${encodeURIComponent(c.id)}`, icon: CalendarDays },
                    ...requestActions.itemsFor(c),
                    { label: "Delete", onSelect: () => setDeleting(c), icon: Trash2, destructive: true, separatorBefore: true },
                  ]}
                />

                {/* Footer — budget + projects */}
                <div className="mt-auto pt-3">
                <div className="flex items-center justify-between border-t border-border/50 pt-2 text-xs">
                  <span className="text-muted-foreground">{projectCount} project{projectCount !== 1 ? "s" : ""}</span>
                  {budgetLabel && c.budget_amount ? (
                    <span className="flex items-center gap-1 font-medium text-emerald-700 dark:text-emerald-400">
                      <Wallet className="h-3 w-3" aria-hidden="true" />
                      {formatCurrency(c.budget_amount, c.currency || undefined, { maximumFractionDigits: 0 })} {budgetLabel}
                    </span>
                  ) : budgetLabel ? (
                    <span className="text-muted-foreground">{budgetLabel}</span>
                  ) : null}
                </div>
                </div>
              </div>
            );
          })}
          {filtered.length === 0 && (
            <p className="py-12 text-center text-sm text-muted-foreground col-span-full">No clients match your search</p>
          )}
        </div>
      )}

      <ClientDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        client={editing}
        users={lookups.users}
        onSave={handleSave}
        ownCompany={ownCompanyClient(clients)}
        portalStatus={editing ? portalStatuses[editing.id] || "" : ""}
        showCustomerInvitations
      />

      {requestActions.dialog}

      <DeleteClientDialog
        client={deleting}
        onOpenChange={(open) => { if (!open) setDeleting(null); }}
        onDelete={deleteClient}
        onMarkInactive={markClientInactive}
      />
    </div>
  );
}