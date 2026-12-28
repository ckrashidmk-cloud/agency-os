import { loadWorkspaceSettings, saveWorkspaceSettings } from "@/lib/workspaceSettingsService";
import UnsavedChangesBar, { useLeaveGuard } from "@/components/UnsavedChangesBar";
import { changedFields, hasChanges, rebaseForm, saveWithoutOverwriting, SaveConflictError } from "@/lib/unsavedChanges";

import React, { useState, useEffect, useCallback } from "react";
import { Link } from "react-router-dom";

import { useToast } from "@/components/ui/use-toast";
import PageHeader from "@/components/PageHeader";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from "@/components/ui/select";
import LogoUploader from "@/components/branding/LogoUploader";
import ColorPicker from "@/components/branding/ColorPicker";
import TerminologyEditor from "@/components/branding/TerminologyEditor";
import CustomFieldsManager from "@/components/branding/CustomFieldsManager";
import { Moon, Sun, Plus, Trash2, Download, RotateCcw, AlertTriangle, CheckCircle2 } from "lucide-react";
import { applyTheme, loadFont, themeContrastIssues } from "@/lib/themeUtils";
import { useSharedList } from "@/lib/sharedLists";
import BrowserListsImport from "@/components/branding/BrowserListsImport";



const FONTS = [
  { value: "system", label: "System Default" },
  { value: "Inter", label: "Inter" },
  { value: "Poppins", label: "Poppins" },
  { value: "Roboto", label: "Roboto" },
  { value: "Outfit", label: "Outfit" },
  { value: "Playfair Display", label: "Playfair Display" },
  { value: "Space Grotesk", label: "Space Grotesk" },
];

const RADII = [
  { value: "sharp", label: "Sharp (0px)" },
  { value: "rounded", label: "Rounded (8px)" },
  { value: "pill", label: "Pill (16px)" },
];

/* ─── Built-in presets ─── */
const BUILT_IN_PRESETS = [
  // Dark themes
  { id: "forest",     label: "Forest",         primary: "#22c55e", secondary: "#0a0a0a", accent: "#1a1a1a", text: "#e0e0e0", sidebar_text: "#d1d5db", mode: "dark"  },
  { id: "ocean",      label: "Ocean",          primary: "#0ea5e9", secondary: "#0f172a", accent: "#1e293b", text: "#e2e8f0", sidebar_text: "#94a3b8", mode: "dark"  },
  { id: "violet",     label: "Violet",         primary: "#8b5cf6", secondary: "#0f0720", accent: "#1e1040", text: "#ede9fe", sidebar_text: "#c4b5fd", mode: "dark"  },
  { id: "sunset",     label: "Sunset",         primary: "#f97316", secondary: "#1c1917", accent: "#292524", text: "#fef3c7", sidebar_text: "#fed7aa", mode: "dark"  },
  { id: "rose",       label: "Rose",           primary: "#f43f5e", secondary: "#1a0a0d", accent: "#2d1318", text: "#ffe4e6", sidebar_text: "#fda4af", mode: "dark"  },
  { id: "teal",       label: "Teal",           primary: "#14b8a6", secondary: "#042f2e", accent: "#134e4a", text: "#ccfbf1", sidebar_text: "#5eead4", mode: "dark"  },
  { id: "amber",      label: "Amber",          primary: "#f59e0b", secondary: "#1c1400", accent: "#292100", text: "#fef9c3", sidebar_text: "#fde68a", mode: "dark"  },
  { id: "midnight",   label: "Midnight",       primary: "#6366f1", secondary: "#020617", accent: "#0f172a", text: "#e2e8f0", sidebar_text: "#a5b4fc", mode: "dark"  },
  // Light themes
  { id: "clean",      label: "Clean White",    primary: "#2563eb", secondary: "#ffffff", accent: "#f1f5f9", text: "#0f172a", sidebar_text: "#334155", mode: "light" },
  { id: "warm",       label: "Warm Sand",      primary: "#d97706", secondary: "#fffbeb", accent: "#fef3c7", text: "#451a03", sidebar_text: "#78350f", mode: "light" },
  { id: "mint",       label: "Mint Fresh",     primary: "#059669", secondary: "#f0fdf4", accent: "#dcfce7", text: "#064e3b", sidebar_text: "#065f46", mode: "light" },
  { id: "lavender",   label: "Lavender",       primary: "#7c3aed", secondary: "#faf5ff", accent: "#f3e8ff", text: "#3b0764", sidebar_text: "#4c1d95", mode: "light" },
  { id: "rose-light", label: "Rose Light",     primary: "#e11d48", secondary: "#fff1f2", accent: "#ffe4e6", text: "#4c0519", sidebar_text: "#881337", mode: "light" },
  { id: "sky",        label: "Sky Blue",       primary: "#0284c7", secondary: "#f0f9ff", accent: "#e0f2fe", text: "#0c4a6e", sidebar_text: "#075985", mode: "light" },
  { id: "slate-pro",  label: "Slate Pro",      primary: "#334155", secondary: "#f8fafc", accent: "#f1f5f9", text: "#0f172a", sidebar_text: "#475569", mode: "light" },
  { id: "peach",      label: "Peach",          primary: "#ea580c", secondary: "#fff7ed", accent: "#ffedd5", text: "#431407", sidebar_text: "#7c2d12", mode: "light" },
];


const DEFAULT_FORM = {
  logo_url: "",
  favicon_url: "",
  collapsed_logo_url: "",
  login_bg_url: "",
  primary_hex: "#22c55e",
  secondary_hex: "#0a0a0a",
  accent_hex: "#1a1a1a",
  text_hex: "#e0e0e0",
  sidebar_text_hex: "#d1d5db",
  font_family: "system",
  border_radius: "rounded",
  theme_mode: "dark",
};

const FORM_KEYS = Object.keys(DEFAULT_FORM);
const FIELD_LABELS = {
  logo_url: "Logo",
  favicon_url: "Favicon",
  collapsed_logo_url: "Collapsed logo",
  login_bg_url: "Login background",
  primary_hex: "Primary colour",
  secondary_hex: "Secondary colour",
  accent_hex: "Accent colour",
  text_hex: "Text colour",
  sidebar_text_hex: "Sidebar text colour",
  font_family: "Font",
  border_radius: "Corner style",
  theme_mode: "Theme mode",
};

/** The Branding form's values for a stored settings record (defaults fill any gaps). */
function brandingFromSettings(s) {
  if (!s) return DEFAULT_FORM;
  return {
    logo_url: s.logo_url || "",
    favicon_url: s.favicon_url || "",
    collapsed_logo_url: s.collapsed_logo_url || "",
    login_bg_url: s.login_bg_url || "",
    primary_hex: s.primary_hex || DEFAULT_FORM.primary_hex,
    secondary_hex: s.secondary_hex || DEFAULT_FORM.secondary_hex,
    accent_hex: s.accent_hex || DEFAULT_FORM.accent_hex,
    text_hex: s.text_hex || DEFAULT_FORM.text_hex,
    sidebar_text_hex: s.sidebar_text_hex || DEFAULT_FORM.sidebar_text_hex,
    font_family: s.font_family || DEFAULT_FORM.font_family,
    border_radius: s.border_radius || DEFAULT_FORM.border_radius,
    theme_mode: s.theme_mode || DEFAULT_FORM.theme_mode,
  };
}

// The fields the Theme tab edits; "Reset to last saved" puts only these back.
const THEME_KEYS = ["primary_hex", "secondary_hex", "accent_hex", "text_hex", "sidebar_text_hex", "font_family", "border_radius", "theme_mode"];

/**
 * A small copy of the app in the colours being edited. applyTheme has already set them
 * on the page, so the app's own colour classes show exactly what will be saved.
 */
function ThemePreview({ name }) {
  return (
    <div role="group" aria-label="Theme preview" className="overflow-hidden rounded-xl border">
      <div className="flex min-h-[13rem]">
        <div className="w-36 shrink-0 space-y-1 bg-sidebar p-3 text-sidebar-foreground max-sm:w-28">
          <p className="mb-3 truncate text-sm font-semibold">{name}</p>
          <p className="rounded-md bg-sidebar-accent px-2 py-1.5 text-xs font-medium text-sidebar-accent-foreground">Dashboard</p>
          <p className="px-2 py-1.5 text-xs">Tasks</p>
          <p className="px-2 py-1.5 text-xs">Clients</p>
        </div>
        <div className="min-w-0 flex-1 space-y-3 bg-background p-4 text-foreground">
          <p className="text-sm font-semibold">Page title</p>
          <div className="space-y-2 rounded-[var(--radius)] border bg-card p-3 text-card-foreground shadow-sm">
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-sm font-medium">Card title</p>
              <span className="rounded-full bg-accent px-2 py-0.5 text-[11px] font-medium text-accent-foreground">Label</span>
            </div>
            <p className="text-xs text-muted-foreground">Supporting text in a card.</p>
            <div className="flex flex-wrap items-center gap-3">
              <span className="inline-flex h-8 items-center rounded-[var(--radius)] bg-primary px-3 text-xs font-medium text-primary-foreground">Button</span>
              <span className="text-xs font-medium text-primary underline">A link</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/** Says which text and background pairs are hard to read. */
function ContrastNotice({ form }) {
  const issues = themeContrastIssues(form);
  if (!issues.length) {
    return <p className="flex items-center gap-2 text-xs text-muted-foreground" role="status"><CheckCircle2 className="h-4 w-4 text-emerald-600" />All text in these colours is easy to read.</p>;
  }
  return (
    <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-100" role="status">
      <p className="flex items-center gap-2 font-medium"><AlertTriangle className="h-4 w-4 shrink-0" />Some text will be hard to read</p>
      <ul className="mt-1 list-disc space-y-0.5 pl-6">
        {issues.map((issue) => <li key={issue.label}>{issue.label}: contrast {issue.ratio}:1, needs at least 4.5:1</li>)}
      </ul>
      <p className="mt-1 text-xs">You can still save; try a darker or lighter colour for these.</p>
    </div>
  );
}

/** The favicon at the sizes browsers really use, in a mock browser tab. */
function FaviconPreview({ url, name }) {
  return (
    <div className="space-y-2 rounded-lg border bg-muted/30 p-3" aria-label="Favicon preview" role="group">
      <p className="text-xs font-medium text-muted-foreground">Preview at real size</p>
      <div className="flex max-w-full items-center gap-2 overflow-hidden rounded-t-lg border border-b-0 bg-background px-3 py-2 shadow-sm">
        {url
          ? <img src={url} alt="Favicon at 16 px" width={16} height={16} className="h-4 w-4 shrink-0 object-contain" />
          : <span className="h-4 w-4 shrink-0 rounded-sm bg-muted" aria-label="No favicon yet" role="img" />}
        <span className="truncate text-xs">{name}</span>
      </div>
      {url && (
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <img src={url} alt="Favicon at 32 px" width={32} height={32} className="h-8 w-8 shrink-0 object-contain" />
          <span>32 px, used on some screens and shortcuts</span>
        </div>
      )}
    </div>
  );
}

export default function BrandingSettings() {
  const { toast } = useToast();
  const [form, setForm] = useState(DEFAULT_FORM);
  // The values as last loaded or saved; only differences from these are saved.
  const [baseline, setBaseline] = useState(DEFAULT_FORM);
  // Shown here, but edited only in Settings > Business details.
  const [workspaceName, setWorkspaceName] = useState("");
  const [saveError, setSaveError] = useState("");
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [saving, setSaving] = useState(false);
  // Saved in the workspace settings, so every admin sees the same presets.
  const presetList = useSharedList("theme_presets");
  const customPresets = presetList.items;
  const [savePresetOpen, setSavePresetOpen] = useState(false);
  const [presetName, setPresetName] = useState("");

  // Load saved settings on mount
  useEffect(() => {
    (async () => {
      try {
        const s = await loadWorkspaceSettings();
        if (s) {
          const loaded = brandingFromSettings(s);
          setWorkspaceName(s.workspace_name || "");
          setForm(loaded);
          setBaseline(loaded);
          // Preview the form values, including defaults for any colours not saved yet
          applyTheme(loaded);
        }
      } catch (e) {
        console.error("Load branding:", e);
        setLoadError(e?.message || "Branding could not be loaded.");
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  const set = useCallback((k, v) => {
    setForm(f => {
      const next = { ...f, [k]: v };
      applyTheme(next);
      return next;
    });
  }, []);

  const applyPreset = (preset) => {
    const next = {
      ...form,
      primary_hex: preset.primary,
      secondary_hex: preset.secondary,
      accent_hex: preset.accent,
      text_hex: preset.text,
      sidebar_text_hex: preset.sidebar_text,
      theme_mode: preset.mode,
    };
    setForm(next);
    applyTheme(next);
  };

  const handleSavePreset = async () => {
    if (!presetName.trim()) return;
    const newPreset = {
      id: "custom_" + Date.now(),
      label: presetName.trim(),
      primary: form.primary_hex,
      secondary: form.secondary_hex,
      accent: form.accent_hex,
      text: form.text_hex,
      sidebar_text: form.sidebar_text_hex,
      mode: form.theme_mode,
    };
    try {
      await presetList.add(newPreset);
      setPresetName("");
      setSavePresetOpen(false);
      toast({ title: "Preset saved", description: `"${newPreset.label}" added to the workspace presets.` });
    } catch (presetError) {
      toast({ title: "Preset not saved", description: presetError?.message || "Please try again.", variant: "destructive" });
    }
  };

  const deleteCustomPreset = async (id) => {
    const preset = customPresets.find((item) => item.id === id);
    if (!preset) return;
    try {
      await presetList.remove(preset);
      toast({ title: "Preset deleted" });
    } catch (presetError) {
      toast({ title: "Preset not deleted", description: presetError?.message || "Please try again.", variant: "destructive" });
    }
  };

  const dirty = hasChanges(form, baseline, FORM_KEYS);
  const themeChanged = hasChanges(form, baseline, THEME_KEYS);
  const resetTheme = () => {
    const next = { ...form, ...Object.fromEntries(THEME_KEYS.map((key) => [key, baseline[key]])) };
    setForm(next);
    applyTheme(next);
  };
  const discard = () => {
    setForm(baseline);
    applyTheme(baseline);
    setSaveError("");
  };
  // Leaving without saving also undoes the live colour preview.
  useLeaveGuard(dirty, { onLeave: () => applyTheme(baseline) });

  const handleSave = async () => {
    if (saving) return;
    setSaving(true);
    setSaveError("");
    try {
      // Only the fields changed here are sent, so a newer value saved on Settings stays.
      const record = await saveWithoutOverwriting({
        changes: changedFields(form, baseline, FORM_KEYS),
        baseline,
        labels: FIELD_LABELS,
        loadStored: async () => brandingFromSettings(await loadWorkspaceSettings()),
        save: (changes) => saveWorkspaceSettings(changes),
      });
      const saved = brandingFromSettings(record);
      setForm(saved);
      setBaseline(saved);
      // WorkspaceSettingsProvider applies and caches the new brand
      window.dispatchEvent(new CustomEvent("branding-updated", { detail: saved }));
      toast({ title: "Branding saved", description: "All changes applied and saved." });
    } catch (e) {
      console.error("Branding save failed:", e);
      setSaveError(e?.message || "Branding could not be saved. Please try again.");
      if (e instanceof SaveConflictError) {
        // Show the newer values for fields not edited here; keep the edits.
        try {
          const stored = brandingFromSettings(await loadWorkspaceSettings());
          const next = rebaseForm(form, baseline, stored, FORM_KEYS);
          setForm(next);
          setBaseline(stored);
          applyTheme(next);
        } catch (reloadError) {
          console.error("Branding reload failed:", reloadError);
        }
      }
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return <div className="py-20 text-center text-sm text-muted-foreground animate-pulse">Loading settings…</div>;
  }

  // Saving now would overwrite the stored brand with the form defaults
  if (loadError) {
    return (
      <div className="py-20 text-center text-sm text-destructive" role="alert">
        Branding could not be loaded, so editing is disabled. Refresh the page to try again. ({loadError})
      </div>
    );
  }

  const allPresets = [...BUILT_IN_PRESETS, ...customPresets];
  const darkPresets = allPresets.filter(p => p.mode === "dark");
  const lightPresets = allPresets.filter(p => p.mode === "light");

  return (
    <div>
      <PageHeader
        title="Branding & Settings"
        description="White-label your workspace with custom logos, colors, and terminology"
        action={null}
      />
      <BrowserListsImport />

      <Tabs defaultValue="brand" className="w-full">
        <TabsList className="mb-6 max-sm:h-auto max-sm:max-w-full max-sm:flex-wrap max-sm:justify-start">
          <TabsTrigger value="brand">Brand Identity</TabsTrigger>
          <TabsTrigger value="theme">Theme & Colors</TabsTrigger>
          <TabsTrigger value="terminology">Terminology</TabsTrigger>
          <TabsTrigger value="fields">Custom Fields</TabsTrigger>
        </TabsList>

        {/* ── Brand Identity ── */}
        <TabsContent value="brand" className="space-y-6">
          <div className="space-y-6 rounded-xl border bg-card p-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="text-sm font-medium">Workspace name</p>
                <p className="text-sm text-muted-foreground" data-testid="branding-workspace-name">{workspaceName || "Agency OS"}</p>
              </div>
              <Link to="/settings/business" className="inline-flex min-h-11 items-center text-sm font-medium text-primary underline-offset-4 hover:underline">Change it in Business details</Link>
            </div>
            <div className="grid gap-6 sm:grid-cols-2">
              <LogoUploader
                label="Main Logo"
                value={form.logo_url}
                onChange={(v) => set("logo_url", v)}
                hint="Best: PNG or SVG with a transparent background, at least 400 × 120 px."
                accept="image/png,image/svg+xml,image/webp,image/jpeg"
              />
              <LogoUploader
                label="Favicon"
                value={form.favicon_url}
                onChange={(v) => set("favicon_url", v)}
                hint="Best: square PNG or ICO, 512 × 512 px. Browsers show it at 16 or 32 px."
                accept="image/png,image/x-icon,image/vnd.microsoft.icon,image/svg+xml,.ico"
              >
                <FaviconPreview url={form.favicon_url} name={workspaceName || "Agency OS"} />
              </LogoUploader>
              <LogoUploader
                label="Collapsed Sidebar Logo"
                value={form.collapsed_logo_url}
                onChange={(v) => set("collapsed_logo_url", v)}
                hint="Best: square PNG or SVG, at least 128 × 128 px."
                accept="image/png,image/svg+xml,image/webp"
              />
              <LogoUploader
                label="Login Background Image"
                value={form.login_bg_url}
                onChange={(v) => set("login_bg_url", v)}
                aspect="wide"
                hint="Best: JPG or WebP, 1920 × 1080 px, under 1 MB."
                accept="image/jpeg,image/webp,image/png"
              />
            </div>
          </div>
        </TabsContent>

        {/* ── Theme & Colors ── */}
        <TabsContent value="theme" className="space-y-6">

          {/* Live preview, contrast and reset */}
          <div className="space-y-3 rounded-xl border bg-card p-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <Label className="text-base font-semibold">Live preview</Label>
              <Button type="button" variant="outline" size="sm" className="gap-2" onClick={resetTheme} disabled={!themeChanged}>
                <RotateCcw className="h-4 w-4" />Reset to last saved
              </Button>
            </div>
            <ThemePreview name={workspaceName || "Agency OS"} />
            <ContrastNotice form={form} />
          </div>

          {/* Theme Mode */}
          <div className="rounded-xl border bg-card p-6 space-y-4">
            <Label className="text-base font-semibold">Theme Mode</Label>
            <div className="flex gap-3">
              <button
                type="button"
                onClick={() => set("theme_mode", "dark")}
                className={`flex items-center gap-2 rounded-lg border px-4 py-2.5 max-md:min-h-11 text-sm font-medium transition-all ${
                  form.theme_mode === "dark"
                    ? "border-primary bg-primary/10 text-primary ring-1 ring-primary"
                    : "border-border bg-background hover:bg-accent"
                }`}
              >
                <Moon className="h-4 w-4" /> Dark Mode
              </button>
              <button
                type="button"
                onClick={() => set("theme_mode", "light")}
                className={`flex items-center gap-2 rounded-lg border px-4 py-2.5 max-md:min-h-11 text-sm font-medium transition-all ${
                  form.theme_mode === "light"
                    ? "border-primary bg-primary/10 text-primary ring-1 ring-primary"
                    : "border-border bg-background hover:bg-accent"
                }`}
              >
                <Sun className="h-4 w-4" /> Light Mode
              </button>
            </div>
          </div>

          {/* ── Dark Presets ── */}
          <div className="rounded-xl border bg-card p-6 space-y-4">
            <div className="flex items-center gap-2">
              <Moon className="h-4 w-4 text-muted-foreground" />
              <Label className="text-base font-semibold">Dark Presets</Label>
            </div>
            <div className="grid grid-cols-4 gap-3 sm:grid-cols-8">
              {darkPresets.map((preset) => {
                const isActive = form.primary_hex.toLowerCase() === preset.primary.toLowerCase() && form.theme_mode === preset.mode;
                const isCustom = preset.id.startsWith("custom_");
                return (
                  <div key={preset.id} className="relative group">
                    <button
                      type="button"
                      title={preset.label}
                      onClick={() => applyPreset(preset)}
                      className={`w-full flex flex-col items-center gap-1.5 rounded-xl border p-2 transition-all hover:scale-105 hover:shadow-md ${
                        isActive ? "border-primary ring-2 ring-primary ring-offset-2 ring-offset-background" : "border-border hover:border-primary/50"
                      }`}
                    >
                      <div className="relative h-8 w-8">
                        <span className="absolute inset-0 rounded-full border border-black/10" style={{ backgroundColor: preset.primary }} />
                        <span className="absolute bottom-0 right-0 h-4 w-4 rounded-full border-2 border-card" style={{ backgroundColor: preset.secondary }} />
                      </div>
                      <span className="text-[10px] font-medium leading-tight text-center">{preset.label}</span>
                    </button>
                    {isCustom && (
                      <button
                        type="button"
                        onClick={() => deleteCustomPreset(preset.id)}
                        // Shown on hover or keyboard focus, and always on phones, with a 44px tap area there.
                        className="absolute -top-1.5 -right-1.5 hidden group-hover:flex focus-visible:flex max-md:flex h-5 w-5 items-center justify-center rounded-full bg-destructive text-destructive-foreground shadow max-md:after:absolute max-md:after:-inset-3 max-md:after:content-['']"
                        title="Delete preset"
                        aria-label={`Delete preset ${preset.label}`}
                      >
                        <Trash2 className="h-2.5 w-2.5" />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {/* ── Light Presets ── */}
          <div className="rounded-xl border bg-card p-6 space-y-4">
            <div className="flex items-center gap-2">
              <Sun className="h-4 w-4 text-amber-500" />
              <Label className="text-base font-semibold">Light Presets</Label>
            </div>
            <div className="grid grid-cols-4 gap-3 sm:grid-cols-8">
              {lightPresets.map((preset) => {
                const isActive = form.primary_hex.toLowerCase() === preset.primary.toLowerCase() && form.theme_mode === preset.mode;
                const isCustom = preset.id.startsWith("custom_");
                return (
                  <div key={preset.id} className="relative group">
                    <button
                      type="button"
                      title={preset.label}
                      onClick={() => applyPreset(preset)}
                      className={`w-full flex flex-col items-center gap-1.5 rounded-xl border p-2 transition-all hover:scale-105 hover:shadow-md ${
                        isActive ? "border-primary ring-2 ring-primary ring-offset-2 ring-offset-background" : "border-border hover:border-primary/50"
                      }`}
                    >
                      <div className="relative h-8 w-8">
                        <span className="absolute inset-0 rounded-full border border-black/20" style={{ backgroundColor: preset.primary }} />
                        <span className="absolute bottom-0 right-0 h-4 w-4 rounded-full border-2 border-card" style={{ backgroundColor: preset.secondary }} />
                      </div>
                      <span className="text-[10px] font-medium leading-tight text-center">{preset.label}</span>
                      <span className="text-[9px] text-amber-700 dark:text-amber-400">☀ Light</span>
                    </button>
                    {isCustom && (
                      <button
                        type="button"
                        onClick={() => deleteCustomPreset(preset.id)}
                        // Shown on hover or keyboard focus, and always on phones, with a 44px tap area there.
                        className="absolute -top-1.5 -right-1.5 hidden group-hover:flex focus-visible:flex max-md:flex h-5 w-5 items-center justify-center rounded-full bg-destructive text-destructive-foreground shadow max-md:after:absolute max-md:after:-inset-3 max-md:after:content-['']"
                        title="Delete preset"
                        aria-label={`Delete preset ${preset.label}`}
                      >
                        <Trash2 className="h-2.5 w-2.5" />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {/* Save Custom Preset */}
          <div className="rounded-xl border border-dashed bg-card p-4">
            <button
              type="button"
              onClick={() => setSavePresetOpen(true)}
              className="flex w-full items-center justify-center gap-2 rounded-lg border border-dashed py-3 text-sm text-muted-foreground hover:border-primary hover:text-primary transition-colors"
            >
              <Plus className="h-4 w-4" /> Save Current Colors as Preset
            </button>
            <p className="mt-2 text-center text-xs text-muted-foreground">Custom presets are shared with every admin, on every device.</p>
          </div>

          {/* Color Pickers */}
          <div className="rounded-xl border bg-card p-6 space-y-4">
            <Label className="text-base font-semibold">Custom Colors</Label>
            <p className="text-xs text-muted-foreground -mt-1">Changes show straight away. Use Save in the bar at the bottom to keep them.</p>
            <div className="grid gap-4 sm:grid-cols-3">
              <ColorPicker label="Primary Color" value={form.primary_hex} onChange={(v) => set("primary_hex", v)} />
              <ColorPicker label="Secondary Color" value={form.secondary_hex} onChange={(v) => set("secondary_hex", v)} />
              <ColorPicker label="Accent Color" value={form.accent_hex} onChange={(v) => set("accent_hex", v)} />
              <ColorPicker label="Text / Font Color" value={form.text_hex} onChange={(v) => set("text_hex", v)} />
              <ColorPicker label="Sidebar Font Color" value={form.sidebar_text_hex} onChange={(v) => set("sidebar_text_hex", v)} />
            </div>
          </div>

          {/* Typography & Radius */}
          <div className="rounded-xl border bg-card p-6 space-y-4">
            <Label className="text-base font-semibold">Typography & Shape</Label>
            <div className="grid gap-6 sm:grid-cols-2">
              <div className="space-y-2">
                <Label>Font Family</Label>
                <Select value={form.font_family} onValueChange={(v) => { set("font_family", v); loadFont(v); }}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {FONTS.map((f) => (
                      <SelectItem key={f.value} value={f.value}>{f.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label>Border Radius</Label>
                <Select value={form.border_radius} onValueChange={(v) => set("border_radius", v)}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {RADII.map((r) => (
                      <SelectItem key={r.value} value={r.value}>{r.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
          </div>

        </TabsContent>

        {/* ── Terminology ── */}
        <TabsContent value="terminology">
          <TerminologyEditor />
        </TabsContent>

        {/* ── Custom Fields ── */}
        <TabsContent value="fields">
          <CustomFieldsManager />
        </TabsContent>
      </Tabs>

      <UnsavedChangesBar dirty={dirty} saving={saving} error={saveError} onSave={handleSave} onDiscard={discard} />

      {/* Save Preset Dialog */}
      <Dialog open={savePresetOpen} onOpenChange={setSavePresetOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Save Color Preset</DialogTitle>
            <DialogDescription>Shared with every admin, on every device.</DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div className="space-y-1.5">
              <Label>Preset Name</Label>
              <Input
                value={presetName}
                onChange={e => setPresetName(e.target.value)}
                placeholder="My Custom Theme"
                autoFocus
                onKeyDown={e => e.key === "Enter" && handleSavePreset()}
              />
            </div>
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <span>Colors:</span>
              {[form.primary_hex, form.secondary_hex, form.accent_hex, form.text_hex, form.sidebar_text_hex].map((c, i) => (
                <span key={i} className="h-5 w-5 rounded-full border" style={{ backgroundColor: c }} />
              ))}
              <span className="ml-auto">{form.theme_mode === "light" ? "☀ Light" : "🌙 Dark"}</span>
            </div>
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setSavePresetOpen(false)}>Cancel</Button>
            <Button onClick={handleSavePreset} disabled={!presetName.trim()} className="gap-2">
              <Download className="h-4 w-4" /> Save Preset
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}