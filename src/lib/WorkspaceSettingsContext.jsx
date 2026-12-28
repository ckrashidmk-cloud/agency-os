import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useAuth } from "@/lib/AuthContext";
import { applyBranding, applyPortalBrand, cacheBranding, resetBranding } from "@/lib/themeUtils";
import { withTimeout } from "@/lib/withTimeout";
import { loadPortalBranding, loadWorkspaceSettings, saveWorkspaceSettings } from "@/lib/workspaceSettingsService";
import { saveWithoutOverwriting } from "@/lib/unsavedChanges";

/** @typedef {Window & { __AGENCY_OS_SETTINGS__?: { default_currency?: string, currency_display?: string, default_language?: string, date_format?: string, timezone?: string } }} SettingsWindow */
/** @type {SettingsWindow} */
const settingsWindow = window;



export const APP_MODULES = [
  { key: "dashboard", label: "Dashboard", path: "/" },
  { key: "my-day", label: "My Day", path: "/my-day" },
  { key: "tasks", label: "Tasks", path: "/tasks" },
  { key: "client-requests", label: "Client requests", path: "/client-requests" },
  { key: "time", label: "Time Tracking", path: "/time" },
  { key: "reports", label: "Daily updates", path: "/reports" },
  { key: "staff", label: "Staff", path: "/staff" },
  { key: "payroll", label: "Payroll", path: "/payroll" },
  { key: "clients", label: "Clients", path: "/clients" },
  { key: "projects", label: "Projects", path: "/projects" },
  { key: "leads", label: "Leads", path: "/leads" },
  { key: "proposals", label: "Proposals", path: "/proposals" },
  { key: "invoices", label: "Invoices", path: "/invoices" },
  { key: "financials", label: "Financials", path: "/financials" },
  { key: "workflows", label: "Workflows", path: "/workflows" },
  { key: "content-calendar", label: "Content Calendar", path: "/content-calendar" },
  { key: "services", label: "Services", path: "/services" },
  { key: "targets", label: "Targets", path: "/targets" },
  { key: "branding", label: "Branding", path: "/branding" },
];

const DEFAULT_MODULES = Object.fromEntries(APP_MODULES.map(({ key }) => [key, true]));
const DEFAULT_SETTINGS = {
  workspace_name: "Agency OS",
  agency_email: "",
  agency_phone: "",
  default_language: "en-US",
  date_format: "dd MMM yyyy",
  timezone: "Asia/Kolkata",
  default_currency: "INR",
  // How amounts show the currency: "symbol" (₹) or "code" (INR).
  currency_display: "symbol",
  default_landing_page: "/",
  portal_hide_assignee_names: false,
  enabled_modules: DEFAULT_MODULES,
};

export function normalizeSettings(record = {}) {
  let savedModules = {};
  try {
    savedModules = JSON.parse(record.enabled_modules_json || "{}");
  } catch {
    savedModules = {};
  }
  if (record.enabled_modules && typeof record.enabled_modules === "object") {
    savedModules = { ...savedModules, ...record.enabled_modules };
  }
  return {
    ...DEFAULT_SETTINGS,
    ...record,
    enabled_modules: { ...DEFAULT_MODULES, ...savedModules, dashboard: true },
  };
}

const WorkspaceSettingsContext = createContext(null);

export function WorkspaceSettingsProvider({ children }) {
  const { user } = useAuth();
  const [settings, setSettings] = useState(DEFAULT_SETTINGS);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const latestLoad = useRef(0);
  // Whose settings are on screen ("<user id>:<role>"). A reload for the same person
  // runs in the background, so pages (and any form open on them) stay on screen.
  const loadedFor = useRef("");
  const [loadedKey, setLoadedKey] = useState("");
  const userId = user?.id || "";
  const role = user?.role || "";

  const loadSettings = useCallback(async () => {
    const loadId = ++latestLoad.current;
    const key = `${userId}:${role}`;
    if (!userId || role === "customer") {
      loadedFor.current = "";
      setLoadedKey("");
      // Customers cannot read workspace settings, so do not leave another user's cached brand on screen.
      if (userId) resetBranding();
      // A customer sees no name until the agency's own name has loaded.
      setSettings(role === "customer" ? { ...DEFAULT_SETTINGS, workspace_name: "" } : DEFAULT_SETTINGS);
      settingsWindow.__AGENCY_OS_SETTINGS__ = DEFAULT_SETTINGS;
      setLoading(false);
      setError("");
      // Customers see the agency's name, logo and colours, and nothing else.
      if (userId && role === "customer") {
        loadPortalBranding()
          .then((branding) => {
            if (loadId !== latestLoad.current || !branding) return;
            const branded = { ...DEFAULT_SETTINGS, workspace_name: "", ...branding };
            setSettings(branded);
            // Colours only, each with readable text on it; page and card colours stay.
            applyPortalBrand(branding);
          })
          .catch((brandingError) => console.warn("Portal branding could not be loaded:", brandingError?.message || brandingError));
      }
      return DEFAULT_SETTINGS;
    }
    const background = loadedFor.current === key;
    if (!background) setLoading(true);
    setError("");
    try {
      const record = await withTimeout(
        loadWorkspaceSettings(),
        "Workspace settings request timed out. Check your connection and retry.",
      );
      if (loadId !== latestLoad.current) return null;
      const normalized = normalizeSettings(record || {});
      if (record) {
        applyBranding(normalized);
        cacheBranding(normalized);
      } else {
        resetBranding();
      }
      setSettings(normalized);
      settingsWindow.__AGENCY_OS_SETTINGS__ = normalized;
      loadedFor.current = key;
      setLoadedKey(key);
      return normalized;
    } catch (loadError) {
      if (loadId !== latestLoad.current) return null;
      console.error("Workspace settings load failed:", loadError);
      // In the background, keep the settings already on screen.
      if (!background) setError(loadError?.message || "Workspace settings could not be loaded.");
      return null;
    } finally {
      if (loadId === latestLoad.current) setLoading(false);
    }
  }, [userId, role]);

  useEffect(() => {
    loadSettings();
  }, [loadSettings]);

  useEffect(() => {
    const handleBrandingUpdate = (event) => {
      if (!event.detail) return;
      applyBranding(event.detail);
      cacheBranding(event.detail);
      setSettings((current) => {
        const next = normalizeSettings({ ...current, ...event.detail });
        settingsWindow.__AGENCY_OS_SETTINGS__ = next;
        return next;
      });
    };
    window.addEventListener("branding-updated", handleBrandingUpdate);
    return () => window.removeEventListener("branding-updated", handleBrandingUpdate);
  }, []);

  /**
   * Saves only the fields in `changes`. With `baseline` (the values the page loaded),
   * it first re-reads the stored settings and refuses, with a SaveConflictError, if a
   * changed field was saved elsewhere in the meantime.
   */
  const saveSettings = useCallback(async (changes, { baseline, labels } = {}) => {
    if (user?.role !== "admin") throw new Error("Only administrators can update workspace settings.");
    const payload = { ...changes };
    delete payload.enabled_modules;
    if ("enabled_modules" in changes) {
      payload.enabled_modules_json = JSON.stringify(normalizeSettings({ enabled_modules: changes.enabled_modules }).enabled_modules);
    }
    if ("workspace_name" in changes) payload.workspace_name = String(changes.workspace_name || "").trim() || "Agency OS";
    const write = () => saveWorkspaceSettings(payload);
    const record = baseline
      ? await saveWithoutOverwriting({
        changes,
        baseline,
        labels,
        loadStored: async () => normalizeSettings((await loadWorkspaceSettings()) || {}),
        save: write,
      })
      : await write();
    // Use the stored record: other fields may have been changed in another window.
    const saved = normalizeSettings(record || {});
    setSettings(saved);
    settingsWindow.__AGENCY_OS_SETTINGS__ = saved;
    window.dispatchEvent(new CustomEvent("branding-updated", { detail: saved }));
    return saved;
  }, [user?.role]);

  // Until this person's settings have loaded (or failed), pages wait. This also
  // covers the moment between sign-in and the first load starting, so a page is
  // never shown with the wrong settings and then removed.
  const waiting = Boolean(userId) && role !== "customer" && loadedKey !== `${userId}:${role}` && !error;
  const value = useMemo(() => ({
    settings,
    loading: loading || waiting,
    error,
    isModuleEnabled: (key) => settings.enabled_modules?.[key] !== false,
    saveSettings,
    reloadSettings: loadSettings,
  }), [settings, loading, waiting, error, saveSettings, loadSettings]);

  return <WorkspaceSettingsContext.Provider value={value}>{children}</WorkspaceSettingsContext.Provider>;
}

export function useWorkspaceSettings() {
  const context = useContext(WorkspaceSettingsContext);
  if (!context) throw new Error("useWorkspaceSettings must be used within WorkspaceSettingsProvider");
  return context;
}
