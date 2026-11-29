import { useSyncExternalStore } from "react";
import type { BabyGrokBotTheme, ResolvedBabyGrokBotTheme } from "./types";

export interface AntigravityThemeMeta {
  id: BabyGrokBotTheme;
  label: string;
  description: string;
  isDark: boolean;
  metaThemeColor: string;
  previewSwatches: [string, string, string];
}

export const ANTIGRAVITY_THEMES: readonly AntigravityThemeMeta[] = [
  {
    id: "auto",
    label: "Follow system",
    description: "Matches macOS / iOS appearance",
    isDark: false,
    metaThemeColor: "#121317",
    previewSwatches: ["#fcfcfc", "#121317", "#8ab4f8"],
  },
  {
    id: "cursor-light",
    label: "Light",
    description: "Crisp daylight canvas",
    isDark: false,
    metaThemeColor: "#fcfcfc",
    previewSwatches: ["#fcfcfc", "#f6f6f7", "#006ceb"],
  },
  {
    id: "antigravity-onyx",
    label: "Antigravity Dark (Onyx)",
    description: "Flagship low-strain slate dark",
    isDark: true,
    metaThemeColor: "#121317",
    previewSwatches: ["#121317", "#1b1d24", "#8ab4f8"],
  },
  {
    id: "antigravity-midnight",
    label: "Antigravity Midnight",
    description: "Deep OLED black contrast",
    isDark: true,
    metaThemeColor: "#07080d",
    previewSwatches: ["#07080d", "#11131c", "#7aa2f7"],
  },
  {
    id: "antigravity-tokyo-night",
    label: "Tokyo Night",
    description: "Indigo night sky & neon blue",
    isDark: true,
    metaThemeColor: "#1a1b26",
    previewSwatches: ["#1a1b26", "#24283b", "#7aa2f7"],
  },
  {
    id: "cursor-dark",
    label: "Classic Charcoal",
    description: "Original warm dark graphite",
    isDark: true,
    metaThemeColor: "#1c1c1c",
    previewSwatches: ["#1c1c1c", "#262626", "#64b5ff"],
  },
];

const DARK_THEMES = new Set<BabyGrokBotTheme>([
  "antigravity-onyx",
  "antigravity-midnight",
  "antigravity-tokyo-night",
  "cursor-dark",
]);

export function isDarkTheme(theme: BabyGrokBotTheme): boolean {
  if (theme === "auto") return getSnapshot();
  return DARK_THEMES.has(theme);
}

export function resolveThemeValue(
  theme: BabyGrokBotTheme,
  systemDark: boolean,
): ResolvedBabyGrokBotTheme {
  if (theme === "auto") {
    return systemDark ? "antigravity-onyx" : "cursor-light";
  }
  return theme;
}

export function syncDocumentTheme(resolvedTheme: ResolvedBabyGrokBotTheme): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  const dark = isDarkTheme(resolvedTheme);
  root.dataset.theme = resolvedTheme;
  root.classList.toggle("dark", dark);
  root.style.colorScheme = dark ? "dark" : "light";

  const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (meta) {
    const entry = ANTIGRAVITY_THEMES.find((item) => item.id === resolvedTheme);
    if (entry) {
      meta.content = entry.metaThemeColor;
    }
  }
}

function subscribe(onStoreChange: () => void) {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return () => undefined;
  }

  const root = document.documentElement;
  const observer = new MutationObserver(onStoreChange);
  const media = window.matchMedia?.("(prefers-color-scheme: dark)");
  const handleMediaChange = () => onStoreChange();

  observer.observe(root, { attributes: true, attributeFilter: ["class"] });
  media?.addEventListener("change", handleMediaChange);

  return () => {
    observer.disconnect();
    media?.removeEventListener("change", handleMediaChange);
  };
}

function getSnapshot() {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return false;
  }

  return (
    document.documentElement.classList.contains("dark") ||
    Boolean(window.matchMedia?.("(prefers-color-scheme: dark)").matches)
  );
}

export function useResolvedBabyGrokBotTheme(
  theme: BabyGrokBotTheme,
): ResolvedBabyGrokBotTheme {
  const systemDark = useSyncExternalStore(subscribe, getSnapshot, () => false);
  return resolveThemeValue(theme, systemDark);
}
