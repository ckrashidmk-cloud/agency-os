import PageLoader from "@/components/PageLoader";
import { PageErrorBoundary } from "@/components/NewVersionNotice";
import { Outlet, NavLink, useLocation } from "react-router-dom";
import {
  LayoutDashboard, Sun, CheckSquare, Clock, Users, Building2,
  FolderOpen, ScrollText, Receipt, DollarSign, GitBranch, Palette,
  Calendar, Wrench, Target, Magnet, ChevronLeft, ChevronRight,
  LogOut, Menu, Plus, Repeat, FileSpreadsheet, BarChart3, NotebookPen, Wallet, CalendarClock, Inbox,
} from "lucide-react";
import { Suspense, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { cn } from "@/lib/utils";
import { useAuth } from "@/lib/AuthContext";
import { useWorkspaceSettings } from "@/lib/WorkspaceSettingsContext";
import { Settings as SettingsIcon } from "lucide-react";
import { useToast } from "@/components/ui/use-toast";
import { isDevelopmentAuthBypass } from "@/lib/supabaseClient";
import { isAdminOnlyPath } from "@/lib/adminOnlyPages";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import SchemaCheckBanner from "@/components/SchemaCheckBanner";
import RecurringRunner from "@/components/RecurringRunner";
import ForgottenTimerPrompt from "@/components/time/ForgottenTimerPrompt";
import RunningTimerBar from "@/components/time/RunningTimerBar";
import NotificationBell from "@/components/notifications/NotificationBell";
import { useIsPhone } from "@/components/RowActions";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { useNewRequestCount } from "@/lib/useNewRequestCount";

// The menu, in groups. Settings is added at the end of Setup for every signed-in user.
export const NAV_GROUPS = [
  { heading: "Work", items: [
    { to: "/", icon: LayoutDashboard, label: "Dashboard" },
    { to: "/my-day", icon: Sun, label: "My Day" },
    { to: "/tasks", icon: CheckSquare, label: "Tasks" },
    // Requests clients send by link, WhatsApp or the portal; the count shows new ones.
    { to: "/client-requests", icon: Inbox, label: "Client requests" },
    { to: "/content-calendar", icon: Calendar, label: "Content Calendar" },
    { to: "/time", icon: Clock, label: "Time Tracking" },
    { to: "/projects", icon: FolderOpen, label: "Projects" },
    // Staff only: their own time and task reports (admins have Reports under Money).
    { to: "/time-reports", icon: BarChart3, label: "Reports", module: "financials", staffOnly: true },
  ] },
  { heading: "Sales", items: [
    { to: "/leads", icon: Magnet, label: "Leads" },
    { to: "/proposals", icon: ScrollText, label: "Proposals" },
    { to: "/invoices", icon: Receipt, label: "Invoices" },
    // Both follow the Invoices module switch.
    { to: "/recurring-invoices", icon: Repeat, label: "Recurring invoices", module: "invoices" },
    { to: "/statements", icon: FileSpreadsheet, label: "Statements", module: "invoices" },
    { to: "/clients", icon: Building2, label: "Clients" },
    { to: "/services", icon: Wrench, label: "Services" },
  ] },
  { heading: "Money", items: [
    { to: "/financials", icon: DollarSign, label: "Financials" },
    // Admins only; follows the Financials module switch.
    { to: "/recurring-expenses", icon: CalendarClock, label: "Recurring expenses", module: "financials" },
    { to: "/targets", icon: Target, label: "Targets" },
    // Follows the Financials module switch.
    { to: "/financial-reports", icon: BarChart3, label: "Reports", module: "financials" },
  ] },
  { heading: "Team", items: [
    { to: "/staff", icon: Users, label: "Staff" },
    // Admins run payroll; staff see only their own payslips there.
    { to: "/payroll", icon: Wallet, label: "Payroll" },
    { to: "/reports", icon: NotebookPen, label: "Daily updates" },
  ] },
  { heading: "Setup", items: [
    { to: "/workflows", icon: GitBranch, label: "Workflows" },
    { to: "/branding", icon: Palette, label: "Branding" },
  ] },
];
const SETTINGS_ITEM = { to: "/settings", icon: SettingsIcon, label: "Settings" };

/** The groups this user may see, with empty groups removed. Keeps the role and module rules. */
export function visibleNavGroups({ isAdmin, isModuleEnabled, showSettings }) {
  return NAV_GROUPS
    .map((group) => {
      const items = group.items.filter(({ to, module: moduleKey, staffOnly }) => {
        const module = moduleKey || (to === "/" ? "dashboard" : to.slice(1));
        if (isAdminOnlyPath(to) && !isAdmin) return false;
        if (staffOnly && isAdmin) return false;
        return isModuleEnabled(module);
      });
      if (group.heading === "Setup" && showSettings) items.push(SETTINGS_ITEM);
      return { ...group, items };
    })
    .filter((group) => group.items.length > 0);
}

function Brand({ settings, collapsed = false }) {
  const workspaceName = settings.workspace_name || "Agency OS";
  const initial = workspaceName.charAt(0).toUpperCase();
  return (
    <>
      {settings.logo_url && !collapsed ? (
        <img src={settings.logo_url} alt="Logo" className="h-8 max-w-[140px] object-contain" />
      ) : settings.collapsed_logo_url && collapsed ? (
        <img src={settings.collapsed_logo_url} alt="Logo" className="h-8 w-8 object-contain" />
      ) : (
        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary text-primary-foreground text-xs font-bold">
          {initial}
        </div>
      )}
      {!collapsed && !settings.logo_url && (
        <span className="font-semibold text-sidebar-foreground truncate">
          {workspaceName}
        </span>
      )}
    </>
  );
}

function NavItemLink({ to, icon: Icon, label, collapsed, onNavigate, badge = 0 }) {
  const link = (
    <NavLink
      to={to}
      end={to === "/"}
      onClick={onNavigate}
      aria-label={collapsed ? label : undefined}
      className={({ isActive }) =>
        cn(
          "relative flex items-center gap-3 rounded-lg px-2 py-2 text-sm text-sidebar-foreground transition-colors max-md:min-h-11 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring",
          collapsed && "justify-center",
          // Light mode keeps dark text for contrast and marks the page with a brand-green bar.
          isActive
            ? "bg-sidebar-accent font-medium before:absolute before:inset-y-1.5 before:left-0 before:w-1 before:rounded-full before:bg-sidebar-primary dark:text-sidebar-primary"
            : "hover:bg-sidebar-accent/50"
        )
      }
    >
      <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
      {!collapsed && <span className="truncate">{label}</span>}
      {badge > 0 && (
        <span className={cn("rounded-full bg-amber-500 px-1.5 text-[11px] font-semibold leading-5 text-black", collapsed ? "absolute right-0.5 top-0.5" : "ml-auto")}
          aria-label={`${badge} new`}>{badge > 99 ? "99+" : badge}</span>
      )}
    </NavLink>
  );
  if (!collapsed) return link;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{link}</TooltipTrigger>
      <TooltipContent side="right" className="border bg-popover text-popover-foreground">{label}</TooltipContent>
    </Tooltip>
  );
}

/** The menu links in groups, shared by the desktop sidebar and the phone drawer. */
function SidebarNav({ groups, collapsed = false, onNavigate, idPrefix = "nav", badges = {} }) {
  return (
    <TooltipProvider delayDuration={200}>
      <nav className="flex-1 overflow-y-auto px-2 py-3" aria-label="Main">
        {groups.map((group, index) => {
          const headingId = `${idPrefix}-${group.heading.toLowerCase()}`;
          return (
            <div key={group.heading} role="group" aria-labelledby={headingId} className={cn(index > 0 && "mt-4")}>
              {collapsed ? (
                // Collapsed: a thin line stands in for the heading; screen readers still get its name.
                <>
                  <span id={headingId} className="sr-only">{group.heading}</span>
                  {index > 0 && <div className="mx-2 mb-2 border-t border-sidebar-border" aria-hidden="true" />}
                </>
              ) : (
                <p id={headingId} className="mb-1 px-2 text-[11px] font-semibold uppercase tracking-wider text-sidebar-foreground/70">
                  {group.heading}
                </p>
              )}
              <div className="space-y-0.5">
                {group.items.map((item) => (
                  <NavItemLink key={item.to} {...item} collapsed={collapsed} onNavigate={onNavigate} badge={badges[item.to] || 0} />
                ))}
              </div>
            </div>
          );
        })}
      </nav>
    </TooltipProvider>
  );
}

function AccountRow({ user, collapsed = false, onSignOut, signingOut }) {
  return (
    <div className={`mb-2 flex items-center gap-2 rounded-lg px-2 py-2 ${collapsed ? "justify-center" : ""}`}>
      <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-emerald-100 text-xs font-semibold text-emerald-950 dark:bg-emerald-950 dark:text-emerald-100">
        {(user?.full_name || user?.email || "U").slice(0, 1).toUpperCase()}
      </div>
      {!collapsed && <div className="min-w-0 flex-1"><p className="truncate text-xs font-medium">{user?.full_name || "Account"}</p><p className="truncate text-[11px] text-muted-foreground">{user?.email}</p></div>}
      <button type="button" onClick={onSignOut} disabled={signingOut} aria-label="Sign out" title="Sign out" className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-sidebar-foreground hover:bg-sidebar-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring disabled:opacity-50 max-md:h-11 max-md:w-11">
        <LogOut className="h-4 w-4" />
      </button>
    </div>
  );
}

export default function Layout() {
  const [collapsed, setCollapsed] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const phone = useIsPhone();
  const { toast } = useToast();
  const [signingOut, setSigningOut] = useState(false);
  const { settings, isModuleEnabled } = useWorkspaceSettings();
  const location = useLocation();
  const showNewTaskButton = Boolean(user) && isModuleEnabled("tasks");
  const navGroups = visibleNavGroups({ isAdmin: user?.role === "admin", isModuleEnabled, showSettings: Boolean(user) });
  const newRequests = useNewRequestCount(Boolean(user) && isModuleEnabled("client-requests"), location.pathname);
  const badges = { "/client-requests": newRequests };


  // Close the phone menu whenever the page changes (including back/forward).
  useEffect(() => {
    setMobileMenuOpen(false);
  }, [location.pathname]);

  const handleSignOut = async () => {
    if (signingOut) return;
    setSigningOut(true);
    try {
      await logout();
      navigate("/login", { replace: true });
    } catch (error) {
      toast({ title: "Could not sign out", description: error.message || "Please retry.", variant: "destructive" });
    } finally {
      setSigningOut(false);
    }
  };

  return (
    <div className={`flex h-[calc(100vh-var(--test-bar-height,0px))] overflow-hidden bg-background ${isDevelopmentAuthBypass ? "pt-10" : ""}`}>
      {isDevelopmentAuthBypass && (
        <div className="fixed inset-x-0 top-0 z-50 border-b border-amber-300 bg-amber-100 px-4 py-2 text-center text-xs font-medium text-amber-950 shadow-sm dark:border-amber-900 dark:bg-amber-950 dark:text-amber-100">
          Development preview — authentication is bypassed locally. No database session is provided; protected reads and writes can fail under Supabase RLS.
        </div>
      )}
      {/* Sidebar (tablet and desktop) */}
      <aside
        className={cn(
          "hidden md:flex flex-col border-r border-sidebar-border bg-sidebar-background transition-all duration-300",
          collapsed ? "w-16" : "w-60"
        )}
      >
        {/* Logo / brand */}
        <div className="flex h-14 items-center gap-3 border-b border-sidebar-border px-4">
          <Brand settings={settings} collapsed={collapsed} />
        </div>

        <SidebarNav groups={navGroups} collapsed={collapsed} idPrefix="sidebar" badges={badges} />

        {/* Collapse toggle */}
        <div className="border-t border-sidebar-border p-2">
          <AccountRow user={user} collapsed={collapsed} onSignOut={handleSignOut} signingOut={signingOut} />
          <button
            onClick={() => setCollapsed((c) => !c)}
            className="flex w-full items-center justify-center gap-2 rounded-lg px-2 py-2 text-sm text-sidebar-foreground hover:bg-sidebar-accent/50 transition-colors"
            aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          >
            {collapsed ? (
              <ChevronRight className="h-4 w-4" />
            ) : (
              <>
                <ChevronLeft className="h-4 w-4" />
                <span>Collapse</span>
              </>
            )}
          </button>
        </div>
      </aside>

      {/* Phone menu drawer: Escape, tapping outside and choosing a page all close it. */}
      <Sheet open={mobileMenuOpen} onOpenChange={setMobileMenuOpen}>
        <SheetContent side="left" className="flex w-[280px] max-w-[85vw] flex-col gap-0 bg-background p-0 md:hidden">
          <SheetTitle className="sr-only">Menu</SheetTitle>
          <SheetDescription className="sr-only">Choose a page</SheetDescription>
          <div className="flex h-14 items-center gap-3 border-b border-sidebar-border px-4 pr-12">
            <Brand settings={settings} />
          </div>
          <SidebarNav groups={navGroups} idPrefix="drawer" onNavigate={() => setMobileMenuOpen(false)} badges={badges} />
          <div className="border-t border-sidebar-border p-2">
            <AccountRow user={user} onSignOut={handleSignOut} signingOut={signingOut} />
          </div>
        </SheetContent>
      </Sheet>

      <div className="flex min-w-0 flex-1 flex-col">
        {/* Phone top bar */}
        <header className="flex h-14 shrink-0 items-center gap-3 border-b border-sidebar-border bg-background px-3 md:hidden">
          <button
            type="button"
            onClick={() => setMobileMenuOpen(true)}
            aria-label="Open menu"
            aria-expanded={mobileMenuOpen}
            className="flex h-11 w-11 items-center justify-center rounded-md text-sidebar-foreground hover:bg-sidebar-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring"
          >
            <Menu className="h-5 w-5" />
          </button>
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <Brand settings={settings} />
          </div>
          {/* One bell at a time, so the count is checked once. */}
          {user && !isDevelopmentAuthBypass && phone && <NotificationBell user={user} />}
        </header>
        {/* Desktop top bar: the bell, on every page. */}
        {user && !isDevelopmentAuthBypass && !phone && (
          <div className="hidden h-12 shrink-0 items-center justify-end border-b border-sidebar-border bg-background px-4 md:flex">
            <NotificationBell user={user} />
          </div>
        )}

        {/* Main content */}
        <main className="min-w-0 flex-1 overflow-y-auto overflow-x-hidden">
          <div className={cn("mx-auto max-w-7xl px-4 py-4 md:px-6 md:py-6", showNewTaskButton && "max-md:pb-24")}>
            {/* Runs in the background; the page below renders without waiting for it. */}
            {user?.role === "admin" && !isDevelopmentAuthBypass && <SchemaCheckBanner userId={user.id} />}
            {user?.role === "admin" && !isDevelopmentAuthBypass && <RecurringRunner userId={user.id} enabled={isModuleEnabled("invoices")} />}
            {/* "Are you still working?" once a timer has run 8 hours, on any page. */}
            {user && !isDevelopmentAuthBypass && <ForgottenTimerPrompt />}
            {/* Your running timer, small, at the top of every page (staff and admins). */}
            {user && !isDevelopmentAuthBypass && <RunningTimerBar user={user} />}
            <PageErrorBoundary resetKey={location.pathname}><Suspense fallback={<PageLoader />}><Outlet /></Suspense></PageErrorBoundary>
          </div>
        </main>

        {/* Phones: New Task. The page above keeps padding at the bottom, so this never covers content. */}
        {showNewTaskButton && (
          <NavLink
            to="/tasks?new=1"
            aria-label="New task"
            title="New task"
            className="fixed bottom-[calc(1rem+env(safe-area-inset-bottom))] right-4 z-40 flex h-14 w-14 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-lg hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 md:hidden"
          >
            <Plus className="h-6 w-6" aria-hidden="true" />
          </NavLink>
        )}
      </div>
    </div>
  );
}
