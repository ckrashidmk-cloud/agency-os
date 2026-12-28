const DEFAULT_TITLE = "Agency OS";
const BRANDING_CACHE_KEY = "__agency_os_branding_cache__";
const CACHED_FIELDS = [
  "workspace_name", "favicon_url", "primary_hex", "secondary_hex", "accent_hex",
  "text_hex", "sidebar_text_hex", "font_family", "border_radius", "theme_mode",
];

// Every custom property applyTheme can set.
const THEME_PROPERTIES = [
  "--primary", "--primary-foreground", "--primary-text", "--ring", "--chart-1",
  "--secondary", "--secondary-foreground", "--accent", "--accent-foreground",
  "--background", "--foreground", "--card", "--card-foreground",
  "--popover", "--popover-foreground", "--muted",
  "--sidebar-background", "--sidebar-foreground", "--sidebar-primary", "--sidebar-primary-foreground",
  "--sidebar-accent", "--sidebar-accent-foreground", "--sidebar-ring",
  "--font-heading", "--font-body", "--font-display", "--radius",
];

// WCAG contrast helpers, so text on and in the brand colour stays readable.
function hexToRgb(hex) {
  const clean = String(hex || "").replace("#", "");
  if (!/^[0-9a-f]{6}$/i.test(clean)) return null;
  return [0, 2, 4].map((index) => parseInt(clean.slice(index, index + 2), 16) / 255);
}

function hslToRgb(h, s, l) {
  const k = (n) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return [f(0), f(8), f(4)];
}

function relativeLuminance([r, g, b]) {
  const channel = (value) => (value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

export function contrastRatio(rgbA, rgbB) {
  const [high, low] = [relativeLuminance(rgbA), relativeLuminance(rgbB)].sort((a, b) => b - a);
  return (high + 0.05) / (low + 0.05);
}

const WHITE = [1, 1, 1];
const NEAR_BLACK = [0.07, 0.07, 0.07];

/** Text colour (HSL parts) for text on the brand colour: white or near-black, whichever reads better. */
export function readableForeground(hex) {
  const rgb = hexToRgb(hex);
  if (!rgb) return "0 0% 7%";
  return contrastRatio(rgb, WHITE) >= contrastRatio(rgb, NEAR_BLACK) ? "0 0% 100%" : "0 0% 7%";
}

/**
 * The brand colour as text on a light background: same hue and saturation, darkened
 * only as far as needed for 4.5:1 against white.
 */
export function brandTextOnLight(hex) {
  const [h, sText, lText] = hexToHsl(hex).split(" ");
  const hue = Number(h);
  const saturation = parseFloat(sText) / 100;
  let lightness = parseFloat(lText) / 100;
  while (lightness > 0 && contrastRatio(hslToRgb(hue, saturation, lightness), WHITE) < 4.5) lightness -= 0.01;
  return `${hue} ${Math.round(saturation * 100)}% ${Math.max(0, Math.round(lightness * 100))}%`;
}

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
    // Text on the brand colour: whichever of white or near-black is easier to read.
    root.style.setProperty("--primary-foreground", readableForeground(settings.primary_hex));
    root.style.setProperty("--sidebar-primary-foreground", readableForeground(settings.primary_hex));
    // Brand-coloured text on light backgrounds (used only in light mode, see index.css).
    root.style.setProperty("--primary-text", brandTextOnLight(settings.primary_hex));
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
// The page and card backgrounds the stylesheet uses in dark mode (index.css: 0 0% 7% and 0 0% 12%).
const DARK_BACKGROUND = [0.07, 0.07, 0.07];
const DARK_CARD = [0.12, 0.12, 0.12];
const hslPartsToRgb = (parts) => {
  const [h, s, l] = parts.split(" ").map((part) => parseFloat(part));
  return hslToRgb(h, s / 100, l / 100);
};

/**
 * Text and background pairs below the 4.5:1 contrast minimum for normal text, using
 * the same colour rules as applyTheme.
 * @returns {{ label: string, ratio: number }[]}
 */
export function themeContrastIssues(settings) {
  const isDark = settings.theme_mode !== "light";
  const text = hexToRgb(settings.text_hex);
  const secondary = hexToRgb(settings.secondary_hex);
  const accent = hexToRgb(settings.accent_hex);
  const primary = hexToRgb(settings.primary_hex);
  const sidebarText = hexToRgb(settings.sidebar_text_hex) || text;
  const background = isDark ? DARK_BACKGROUND : secondary;
  const card = isDark ? DARK_CARD : secondary;

  const pairs = [
    ["Text on the page", text, background],
    ["Text on cards", text, card],
    ["Sidebar text", sidebarText, secondary],
    ["Sidebar text on the selected item", sidebarText, accent],
    ["Text on labels", text, accent],
    ["Button text", primary && hslPartsToRgb(readableForeground(settings.primary_hex)), primary],
  ];
  // In light mode brand-coloured text is darkened automatically; in dark mode it is not.
  if (isDark) pairs.push(["Brand-coloured text and links", primary, background]);

  return pairs
    .filter(([, foreground, back]) => foreground && back)
    .map(([label, foreground, back]) => ({ label, ratio: Math.round(contrastRatio(foreground, back) * 10) / 10 }))
    .filter((pair) => pair.ratio < 4.5);
}

// Set by applyPortalBrand, cleared by clearPortalBrand.
const PORTAL_PROPERTIES = [
  "--primary", "--ring", "--primary-foreground", "--primary-text",
  "--secondary", "--secondary-foreground", "--accent", "--accent-foreground",
];

/**
 * The agency's colours in the customer portal. Unlike applyTheme it never changes
 * the page, card or text colours, and every brand colour gets its own readable
 * text colour (white or near-black, whichever contrasts more), so any brand
 * colour stays readable.
 */
export function applyPortalBrand({ primary_hex, secondary_hex, accent_hex } = {}) {
  const root = document.documentElement;
  clearPortalBrand();
  if (primary_hex) {
    root.style.setProperty("--primary", hexToHsl(primary_hex));
    root.style.setProperty("--ring", hexToHsl(primary_hex));
    root.style.setProperty("--primary-foreground", readableForeground(primary_hex));
    root.style.setProperty("--primary-text", brandTextOnLight(primary_hex));
  }
  if (secondary_hex) {
    root.style.setProperty("--secondary", hexToHsl(secondary_hex));
    root.style.setProperty("--secondary-foreground", readableForeground(secondary_hex));
  }
  if (accent_hex) {
    root.style.setProperty("--accent", hexToHsl(accent_hex));
    root.style.setProperty("--accent-foreground", readableForeground(accent_hex));
  }
}

export function clearPortalBrand() {
  PORTAL_PROPERTIES.forEach((property) => document.documentElement.style.removeProperty(property));
}
