import PageLoader from "@/components/PageLoader";
import { Outlet, NavLink, useLocation } from "react-router-dom";
import {
  LayoutDashboard, Sun, CheckSquare, Clock, FileText, Users, Building2,
  FolderOpen, ScrollText, Receipt, DollarSign, GitBranch, Palette,
  Calendar, Wrench, Target, ChevronLeft, ChevronRight,
  LogOut, Menu,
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

const navItems = [
  { to: "/", icon: LayoutDashboard, label: "Dashboard" },
  { to: "/my-day", icon: Sun, label: "My Day" },
  { to: "/tasks", icon: CheckSquare, label: "Tasks" },
  { to: "/time", icon: Clock, label: "Time Tracking" },
  { to: "/reports", icon: FileText, label: "Status Reports" },
  { to: "/staff", icon: Users, label: "Staff" },
  { to: "/clients", icon: Building2, label: "Clients" },
  { to: "/projects", icon: FolderOpen, label: "Projects" },
  { to: "/proposals", icon: ScrollText, label: "Proposals" },
  { to: "/invoices", icon: Receipt, label: "Invoices" },
  { to: "/financials", icon: DollarSign, label: "Financials" },
  { to: "/workflows", icon: GitBranch, label: "Workflows" },
  { to: "/content-calendar", icon: Calendar, label: "Content Calendar" },
  { to: "/services", icon: Wrench, label: "Services" },
  { to: "/targets", icon: Target, label: "Targets" },
  { to: "/branding", icon: Palette, label: "Branding" },
];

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

/** The menu links, shared by the desktop sidebar and the phone drawer. */
function SidebarNav({ items, collapsed = false, showSettings, pathname, onNavigate }) {
  return (
    <nav className="flex-1 overflow-y-auto py-3 space-y-0.5 px-2" aria-label="Main">
      {items.map(({ to, icon: Icon, label }) => (
        <NavLink
          key={to}
          to={to}
          end={to === "/"}
          onClick={onNavigate}
          className={({ isActive }) =>
            cn(
              "flex items-center gap-3 rounded-lg px-2 py-2 text-sm transition-colors",
              isActive
                ? "bg-sidebar-accent text-sidebar-primary font-medium"
                : "text-sidebar-foreground hover:bg-sidebar-accent/50 hover:text-sidebar-foreground"
            )
          }
        >
          <Icon className="h-4 w-4 shrink-0" />
          {!collapsed && <span className="truncate">{label}</span>}
        </NavLink>
      ))}
      {showSettings && (
        <NavLink
          to="/settings"
          onClick={onNavigate}
          className={() =>
            cn(
              "flex items-center gap-3 rounded-lg px-2 py-2 text-sm transition-colors",
              pathname === "/settings"
                ? "bg-sidebar-accent text-sidebar-primary font-medium"
                : "text-sidebar-foreground hover:bg-sidebar-accent/50 hover:text-sidebar-foreground"
            )
          }
        >
          <SettingsIcon className="h-4 w-4 shrink-0" />
          {!collapsed && <span className="truncate">Settings</span>}
        </NavLink>
      )}
    </nav>
  );
}

function AccountRow({ user, collapsed = false, onSignOut, signingOut }) {
  return (
    <div className={`mb-2 flex items-center gap-2 rounded-lg px-2 py-2 ${collapsed ? "justify-center" : ""}`}>
      <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-emerald-100 text-xs font-semibold text-emerald-950 dark:bg-emerald-950 dark:text-emerald-100">
        {(user?.full_name || user?.email || "U").slice(0, 1).toUpperCase()}
      </div>
      {!collapsed && <div className="min-w-0 flex-1"><p className="truncate text-xs font-medium">{user?.full_name || "Account"}</p><p className="truncate text-[11px] text-muted-foreground">{user?.email}</p></div>}
      <button type="button" onClick={onSignOut} disabled={signingOut} aria-label="Sign out" title="Sign out" className="rounded-md p-2 text-sidebar-foreground hover:bg-sidebar-accent/50 disabled:opacity-50">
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
  const { toast } = useToast();
  const [signingOut, setSigningOut] = useState(false);
  const { settings, isModuleEnabled } = useWorkspaceSettings();
  const location = useLocation();
  const visibleNavItems = navItems.filter(({ to }) => {
    const module = to === "/" ? "dashboard" : to.slice(1);
    if (isAdminOnlyPath(to) && user?.role !== "admin") return false;
    return isModuleEnabled(module);
  });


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
    <div className={`flex h-screen overflow-hidden bg-background ${isDevelopmentAuthBypass ? "pt-10" : ""}`}>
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

        <SidebarNav items={visibleNavItems} collapsed={collapsed} showSettings={Boolean(user)} pathname={location.pathname} />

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
          <SidebarNav
            items={visibleNavItems}
            showSettings={Boolean(user)}
            pathname={location.pathname}
            onNavigate={() => setMobileMenuOpen(false)}
          />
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
            className="rounded-md p-2 text-sidebar-foreground hover:bg-sidebar-accent/50"
          >
            <Menu className="h-5 w-5" />
          </button>
          <div className="flex min-w-0 items-center gap-2">
            <Brand settings={settings} />
          </div>
        </header>

        {/* Main content */}
        <main className="min-w-0 flex-1 overflow-y-auto">
          <div className="mx-auto max-w-7xl px-4 py-4 md:px-6 md:py-6">
            {/* Runs in the background; the page below renders without waiting for it. */}
            {user?.role === "admin" && !isDevelopmentAuthBypass && <SchemaCheckBanner userId={user.id} />}
            <Suspense fallback={<PageLoader />}><Outlet /></Suspense>
          </div>
        </main>
      </div>
    </div>
  );
}
