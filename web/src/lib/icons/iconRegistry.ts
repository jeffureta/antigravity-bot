import type { GrokBotIconName } from "../grok-bot/types";

export const ICON_CACHE_STORAGE_KEY = "agybot-lucide-cache-v1";

export const LUCIDE_ICON_MAP: Record<GrokBotIconName, string> = {
  search: "search",
  close: "x",
  person: "user",
  people: "users",
  info: "info",
  "device-desktop": "monitor",
  plus: "plus",
  mic: "mic",
  "arrow-up": "arrow-up",
  check: "check",
  clock: "clock",
  globe: "globe",
  pencil: "pencil",
  "pencil-square": "square-pen",
  loading: "loader-2",
  "check-circle": "check-circle-2",
  "x-circle": "x-circle",
  trash: "trash-2",
  "funnel-simple": "list-filter",
  gear: "settings",
  brain: "brain",
  image: "image",
  link: "link",
  "chevron-left": "chevron-left",
  "chevron-right": "chevron-right",
  "git-branch": "git-branch",
  "plus-minus": "plus-slash-minus",
  "arrow-right-up": "arrow-up-right",
  pin: "pin",
  "panel-left-open": "panel-left-open",
  "panel-left-close": "panel-left-close",
  smartphone: "smartphone",
  "volume-2": "volume-2",
  "volume-x": "volume-x",
  square: "square",
  sun: "sun",
  moon: "moon",
  copy: "copy",
  "more-horizontal": "more-horizontal",
  "maximize-2": "maximize-2",
};

/**
 * Clean 24x24 Lucide-compatible inline SVG fallback primitives so first paint
 * and offline iPhone PWA sessions render crisp icons immediately.
 */
const FALLBACK_INNER_SVG: Record<GrokBotIconName, string> = {
  search: `<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>`,
  close: `<path d="M18 6 6 18"/><path d="m6 6 12 12"/>`,
  person: `<path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>`,
  people: `<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>`,
  info: `<circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/>`,
  "device-desktop": `<rect width="20" height="14" x="2" y="3" rx="2"/><line x1="8" x2="16" y1="21" y2="21"/><line x1="12" x2="12" y1="17" y2="21"/>`,
  plus: `<path d="M5 12h14"/><path d="M12 5v14"/>`,
  mic: `<path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" x2="12" y1="19" y2="22"/>`,
  "arrow-up": `<path d="m5 12 7-7 7 7"/><path d="M12 19V5"/>`,
  check: `<path d="M20 6 9 17l-5-5"/>`,
  clock: `<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>`,
  globe: `<circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"/><path d="M2 12h20"/>`,
  pencil: `<path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"/><path d="m15 5 4 4"/>`,
  "pencil-square": `<path d="M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.375 2.625a1 1 0 0 1 3 3l-9.013 9.014a2 2 0 0 1-.853.505l-2.873.84a.5.5 0 0 1-.62-.62l.84-2.873a2 2 0 0 1 .506-.852z"/>`,
  loading: `<path d="M21 12a9 9 0 1 1-6.219-8.56"/>`,
  "check-circle": `<circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/>`,
  "x-circle": `<circle cx="12" cy="12" r="10"/><path d="m15 9-6 6"/><path d="m9 9 6 6"/>`,
  trash: `<path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/><line x1="10" x2="10" y1="11" y2="17"/><line x1="14" x2="14" y1="11" y2="17"/>`,
  "funnel-simple": `<path d="M3 6h18"/><path d="M7 12h10"/><path d="M10 18h4"/>`,
  gear: `<path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/>`,
  brain: `<path d="M12 5a3 3 0 1 0-5.997.125 4 4 0 0 0-2.526 5.77 4 4 0 0 0 .556 6.588A4 4 0 1 0 12 18Z"/><path d="M12 5a3 3 0 1 1 5.997.125 4 4 0 0 1 2.526 5.77 4 4 0 0 1-.556 6.588A4 4 0 1 1 12 18Z"/><path d="M15 13a4.5 4.5 0 0 1-3-4 4.5 4.5 0 0 1-3 4"/>`,
  image: `<rect width="18" height="18" x="3" y="3" rx="2" ry="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/>`,
  link: `<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>`,
  "chevron-left": `<path d="m15 18-6-6 6-6"/>`,
  "chevron-right": `<path d="m9 18 6-6-6-6"/>`,
  "git-branch": `<line x1="6" x2="6" y1="3" y2="15"/><circle cx="18" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M18 9a9 9 0 0 1-9 9"/>`,
  "plus-minus": `<path d="M5 7h6"/><path d="M8 4v6"/><path d="M13 17h6"/><path d="M5 19 19 5"/>`,
  "arrow-right-up": `<path d="M7 7h10v10"/><path d="M7 17 17 7"/>`,
  pin: `<path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/>`,
  "panel-left-open": `<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M9 3v18"/><path d="m14 9 3 3-3 3"/>`,
  "panel-left-close": `<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M9 3v18"/><path d="m16 15-3-3 3-3"/>`,
  smartphone: `<rect width="14" height="20" x="5" y="2" rx="2" ry="2"/><path d="M12 18h.01"/>`,
  "volume-2": `<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/>`,
  "volume-x": `<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="22" x2="16" y1="9" y2="15"/><line x1="16" x2="22" y1="9" y2="15"/>`,
  square: `<rect width="14" height="14" x="5" y="5" rx="2"/>`,
  sun: `<circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/>`,
  moon: `<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/>`,
  copy: `<rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>`,
  "more-horizontal": `<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>`,
  "maximize-2": `<polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" x2="14" y1="3" y2="10"/><line x1="3" x2="10" y1="21" y2="14"/>`,
};

const ALLOWED_TAGS = new Set([
  "path",
  "circle",
  "rect",
  "line",
  "polyline",
  "polygon",
  "ellipse",
]);

const ALLOWED_ATTRS = new Set([
  "d",
  "cx",
  "cy",
  "r",
  "rx",
  "ry",
  "x",
  "y",
  "x1",
  "y1",
  "x2",
  "y2",
  "width",
  "height",
  "points",
  "transform",
  "fill",
  "stroke",
  "stroke-width",
  "stroke-linecap",
  "stroke-linejoin",
]);

const memoryCache = new Map<string, string>();
const inflightRequests = new Map<string, Promise<string | null>>();
let storageHydrated = false;

function hydrateFromStorage(): void {
  if (storageHydrated || typeof window === "undefined") return;
  storageHydrated = true;
  try {
    const raw = window.localStorage.getItem(ICON_CACHE_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Record<string, string>;
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === "string" && v.trim()) {
        memoryCache.set(k, v);
      }
    }
  } catch {
    // Ignore storage read errors
  }
}

function persistToStorage(): void {
  if (typeof window === "undefined") return;
  try {
    const obj: Record<string, string> = {};
    for (const [k, v] of memoryCache.entries()) {
      obj[k] = v;
    }
    window.localStorage.setItem(ICON_CACHE_STORAGE_KEY, JSON.stringify(obj));
  } catch {
    // Ignore storage quota/private mode errors
  }
}

/**
 * Strips scripts, event handlers, and unsafe tags from CDN SVGs, returning
 * clean inner vector markup safe for injection inside a controlled <svg>.
 */
export function sanitizeLucideSvg(rawSvg: string): string | null {
  if (!rawSvg || typeof rawSvg !== "string") return null;

  if (typeof DOMParser !== "undefined") {
    try {
      const parser = new DOMParser();
      const doc = parser.parseFromString(rawSvg, "image/svg+xml");
      const svg = doc.querySelector("svg");
      if (!svg) return null;

      const out: string[] = [];
      for (const el of Array.from(svg.querySelectorAll("*"))) {
        const tag = el.tagName.toLowerCase();
        if (!ALLOWED_TAGS.has(tag)) continue;
        const attrs: string[] = [];
        for (const attr of Array.from(el.attributes)) {
          const name = attr.name.toLowerCase();
          if (name.startsWith("on") || !ALLOWED_ATTRS.has(name)) continue;
          const val = attr.value.replace(/"/g, "&quot;");
          if (/javascript:/i.test(val)) continue;
          attrs.push(`${name}="${val}"`);
        }
        out.push(`<${tag}${attrs.length ? " " + attrs.join(" ") : ""}/>`);
      }
      return out.length > 0 ? out.join("") : null;
    } catch {
      return null;
    }
  }

  return null;
}

export function getFallbackInnerSvg(name: GrokBotIconName): string {
  return FALLBACK_INNER_SVG[name] ?? "";
}

export function getCachedLucideSvg(name: GrokBotIconName): string | null {
  hydrateFromStorage();
  const lucideName = LUCIDE_ICON_MAP[name];
  return memoryCache.get(lucideName) ?? null;
}

export async function loadLucideIcon(
  name: GrokBotIconName,
): Promise<{ innerHtml: string; source: "cdn" | "cache" | "fallback" }> {
  hydrateFromStorage();
  const lucideName = LUCIDE_ICON_MAP[name];
  const cached = memoryCache.get(lucideName);
  if (cached) {
    return { innerHtml: cached, source: "cache" };
  }

  let promise = inflightRequests.get(lucideName);
  if (!promise) {
    promise = (async () => {
      const urls = [
        `https://cdn.jsdelivr.net/npm/lucide-static@0.469.0/icons/${lucideName}.svg`,
        `https://api.iconify.design/lucide/${lucideName}.svg`,
      ];
      for (const url of urls) {
        try {
          const res = await fetch(url, { mode: "cors" });
          if (!res.ok) continue;
          const text = await res.text();
          const clean = sanitizeLucideSvg(text);
          if (clean) {
            memoryCache.set(lucideName, clean);
            persistToStorage();
            return clean;
          }
        } catch {
          // Try next CDN or fall back cleanly
        }
      }
      return null;
    })().finally(() => {
      inflightRequests.delete(lucideName);
    });
    inflightRequests.set(lucideName, promise);
  }

  const fetched = await promise;
  if (fetched) {
    return { innerHtml: fetched, source: "cdn" };
  }
  return { innerHtml: getFallbackInnerSvg(name), source: "fallback" };
}

export function clearIconCacheForTests(): void {
  memoryCache.clear();
  inflightRequests.clear();
  storageHydrated = false;
}
