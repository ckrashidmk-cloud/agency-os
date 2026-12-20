const DEFAULT_TITLE = "Agency OS";
const BRANDING_CACHE_KEY = "__agency_os_branding_cache__";
const CACHED_FIELDS = [
  "workspace_name", "favicon_url", "primary_hex", "secondary_hex", "accent_hex",
  "text_hex", "sidebar_text_hex", "font_family", "border_radius", "theme_mode",
];

// Every custom property applyTheme can set.
const THEME_PROPERTIES = [
  "--primary", "--primary-foreground", "--ring", "--chart-1",
  "--secondary", "--secondary-foreground", "--accent", "--accent-foreground",
  "--background", "--foreground", "--card", "--card-foreground",
  "--popover", "--popover-foreground", "--muted",
  "--sidebar-background", "--sidebar-foreground", "--sidebar-primary", "--sidebar-primary-foreground",
  "--sidebar-accent", "--sidebar-accent-foreground", "--sidebar-ring",
  "--font-heading", "--font-body", "--font-display", "--radius",
];

export function hexToHsl(hex) {
  hex = (hex || "").replace("#", "");
  if (hex.length !== 6) return "135 100% 50%";
  const r = parseInt(hex.substring(0, 2), 16) / 255;
  const g = parseInt(hex.substring(2, 4), 16) / 255;
  const b = parseInt(hex.substring(4, 6), 16) / 255;

  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  let h = 0;
  let s = 0;
  const l = (max + min) / 2;

  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case r:
        h = (g - b) / d + (g < b ? 6 : 0);
        break;
      case g:
        h = (b - r) / d + 2;
        break;
      case b:
        h = (r - g) / d + 4;
        break;
    }
    h /= 6;
  }

  return `${Math.round(h * 360)} ${Math.round(s * 100)}% ${Math.round(l * 100)}%`;
}

/**
 * Apply a full set of branding settings to CSS custom properties.
 * Also handles light/dark mode and background/card/popover/border/input/muted vars.
 */
export function applyTheme(settings) {
  const root = document.documentElement;
  const isDark = settings.theme_mode !== "light";

  // Clear the previous theme so values missing from this one fall back to the stylesheet
  THEME_PROPERTIES.forEach((property) => root.style.removeProperty(property));

  // Apply dark/light class
  if (isDark) {
    root.classList.add("dark");
    root.classList.remove("light");
  } else {
    root.classList.remove("dark");
    root.classList.add("light");
  }

  if (settings.primary_hex) {
    const hsl = hexToHsl(settings.primary_hex);
    root.style.setProperty("--primary", hsl);
    root.style.setProperty("--ring", hsl);
    root.style.setProperty("--sidebar-primary", hsl);
    root.style.setProperty("--sidebar-ring", hsl);
    root.style.setProperty("--chart-1", hsl);
    root.style.setProperty("--primary-foreground", isDark ? "0 0% 7%" : "0 0% 100%");
    root.style.setProperty("--sidebar-primary-foreground", isDark ? "0 0% 7%" : "0 0% 100%");
  }
  if (settings.secondary_hex) {
    const secHsl = hexToHsl(settings.secondary_hex);
    root.style.setProperty("--secondary", secHsl);
    root.style.setProperty("--sidebar-background", secHsl);
    // For light mode, we also set background + card from secondary
    if (!isDark) {
      root.style.setProperty("--background", secHsl);
      root.style.setProperty("--card", secHsl);
      root.style.setProperty("--popover", secHsl);
    }
  }
  if (settings.accent_hex) {
    const accHsl = hexToHsl(settings.accent_hex);
    root.style.setProperty("--accent", accHsl);
    root.style.setProperty("--sidebar-accent", accHsl);
    if (!isDark) {
      root.style.setProperty("--muted", accHsl);
    }
  }
  if (settings.text_hex) {
    const txtHsl = hexToHsl(settings.text_hex);
    root.style.setProperty("--foreground", txtHsl);
    root.style.setProperty("--card-foreground", txtHsl);
    root.style.setProperty("--popover-foreground", txtHsl);
    root.style.setProperty("--secondary-foreground", txtHsl);
    root.style.setProperty("--accent-foreground", txtHsl);
    root.style.setProperty("--sidebar-foreground", txtHsl);
    root.style.setProperty("--sidebar-accent-foreground", txtHsl);
  }
  if (settings.sidebar_text_hex) {
    const sbHsl = hexToHsl(settings.sidebar_text_hex);
    root.style.setProperty("--sidebar-foreground", sbHsl);
    root.style.setProperty("--sidebar-accent-foreground", sbHsl);
  }
  if (settings.font_family && settings.font_family !== "system") {
    const fontStack = `'${settings.font_family}', ui-sans-serif, system-ui, sans-serif`;
    root.style.setProperty("--font-heading", fontStack);
    root.style.setProperty("--font-body", fontStack);
    root.style.setProperty("--font-display", fontStack);
    loadFont(settings.font_family);
  }
  if (settings.border_radius) {
    const map = { sharp: "0px", rounded: "0.5rem", pill: "1rem" };
    root.style.setProperty("--radius", map[settings.border_radius] || "0.5rem");
  }
}

/** Apply everything the workspace brand controls outside React: colours, font, favicon and title. */
export function applyBranding(settings) {
  applyTheme(settings);
  updateFavicon(settings.favicon_url);
  updateTitle(settings.workspace_name || DEFAULT_TITLE);
}

/** Return to the stylesheet defaults and forget the cached brand. */
export function resetBranding() {
  applyBranding({});
  try {
    localStorage.removeItem(BRANDING_CACHE_KEY);
  } catch {
    // Storage can be unavailable; the cache is optional.
  }
}

/** Remember the brand so the next page load can paint it before the database responds. */
export function cacheBranding(settings) {
  try {
    const branding = Object.fromEntries(CACHED_FIELDS.map((field) => [field, settings[field]]));
    localStorage.setItem(BRANDING_CACHE_KEY, JSON.stringify(branding));
  } catch {
    // Storage can be unavailable; the cache is optional.
  }
}

/** Paint the last known brand before first render. The database value replaces it once loaded. */
export function applyCachedBranding() {
  try {
    const cached = JSON.parse(localStorage.getItem(BRANDING_CACHE_KEY) || "null");
    if (cached && typeof cached === "object") applyBranding(cached);
  } catch (error) {
    console.warn("[themeUtils] Ignoring unreadable branding cache:", error);
  }
}

export function loadFont(fontFamily) {
  if (!fontFamily || fontFamily === "system") return;
  const id = `google-font-${fontFamily.replace(/\s+/g, "-").toLowerCase()}`;
  if (document.getElementById(id)) return;
  const link = document.createElement("link");
  link.id = id;
  link.rel = "stylesheet";
  link.href = `https://fonts.googleapis.com/css2?family=${fontFamily.replace(/\s+/g, "+")}:wght@300;400;500;600;700&display=swap`;
  document.head.appendChild(link);
}

export function updateFavicon(faviconUrl) {
  let link = document.querySelector("link[rel~='icon']");
  if (!faviconUrl) {
    link?.remove();
    return;
  }
  if (!link) {
    link = document.createElement("link");
    link.rel = "icon";
    document.head.appendChild(link);
  }
  link.href = faviconUrl;
}

export function updateTitle(workspaceName) {
  if (workspaceName) document.title = workspaceName;
}