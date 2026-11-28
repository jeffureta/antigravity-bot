import fs from "node:fs";
import path from "node:path";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi, beforeEach } from "vitest";
import { ConnectPhoneModal } from "../src/components/grok-bot/ConnectPhoneModal";
import { antigravityApi } from "../src/lib/api/antigravityClient";
import * as themeModule from "../src/lib/theme";
import { getAgentHue } from "../src/lib/types";
import { GrokBotIcon } from "../src/components/grok-bot/GrokBotIcon";
import { GrokBotStoreProvider } from "../src/lib/grok-bot/store";
import { Sidebar } from "../src/components/grok-bot/Sidebar";
import type { GrokBotContent } from "../src/lib/grok-bot/types";

const WEB_SRC_DIR = path.resolve(__dirname, "../src");

function walkFiles(dir: string, exts: string[]): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkFiles(full, exts));
    } else if (exts.some((ext) => entry.name.endsWith(ext))) {
      out.push(full);
    }
  }
  return out;
}

describe("Step 1: Antigravity Dark Modes, CSS Token Coverage & ConnectPhoneModal", () => {
  beforeEach(() => {
    document.documentElement.className = "";
    delete document.documentElement.dataset.theme;
  });

  it("defines Antigravity theme pack metadata, isDarkTheme, and syncDocumentTheme", () => {
    const mod = themeModule as Record<string, unknown>;
    expect(Array.isArray(mod.ANTIGRAVITY_THEMES)).toBe(true);
    const themes = mod.ANTIGRAVITY_THEMES as Array<{ id: string; isDark: boolean }>;
    const ids = themes.map((t) => t.id);
    expect(ids).toEqual([
      "auto",
      "cursor-light",
      "antigravity-onyx",
      "antigravity-midnight",
      "antigravity-tokyo-night",
      "cursor-dark",
    ]);

    const isDarkTheme = mod.isDarkTheme as (t: string) => boolean;
    const syncDocumentTheme = mod.syncDocumentTheme as (t: string) => void;
    expect(typeof isDarkTheme).toBe("function");
    expect(typeof syncDocumentTheme).toBe("function");

    expect(isDarkTheme("cursor-light")).toBe(false);
    expect(isDarkTheme("antigravity-onyx")).toBe(true);
    expect(isDarkTheme("antigravity-midnight")).toBe(true);
    expect(isDarkTheme("antigravity-tokyo-night")).toBe(true);
    expect(isDarkTheme("cursor-dark")).toBe(true);

    const meta = document.createElement("meta");
    meta.name = "theme-color";
    meta.content = "#07080e";
    document.head.appendChild(meta);

    syncDocumentTheme("antigravity-tokyo-night");
    expect(document.documentElement.dataset.theme).toBe("antigravity-tokyo-night");
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(meta.content).not.toBe("#07080e");

    syncDocumentTheme("cursor-light");
    expect(document.documentElement.dataset.theme).toBe("cursor-light");
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    meta.remove();
  });

  it("maps cobalt, emerald, amber, and rose in HUE_ALIASES deterministically", () => {
    expect(getAgentHue("BotA", "cobalt")).toBe(getAgentHue("BotB", "cobalt"));
    expect(getAgentHue("BotA", "emerald")).toBe(getAgentHue("BotB", "emerald"));
    expect(getAgentHue("BotA", "amber")).toBe(getAgentHue("BotB", "amber"));
    expect(getAgentHue("BotA", "rose")).toBe(getAgentHue("BotB", "rose"));
  });

  it("defines every referenced --grok-bot-* and --cursor-* token in antigravity-themes.css across all 5 resolved themes", () => {
    const themesCssPath = path.join(WEB_SRC_DIR, "styles/antigravity-themes.css");
    expect(fs.existsSync(themesCssPath)).toBe(true);
    const themesCss = fs.readFileSync(themesCssPath, "utf-8");

    const requiredSelectors = [
      ":root",
      "antigravity-onyx",
      "antigravity-midnight",
      "antigravity-tokyo-night",
      "cursor-dark",
    ];
    for (const sel of requiredSelectors) {
      expect(themesCss).toContain(sel);
    }

    const srcFiles = walkFiles(WEB_SRC_DIR, [".ts", ".tsx", ".css"]);
    const referencedTokens = new Set<string>();
    const varRegex = /var\((--(?:grok-bot|cursor)-[a-z0-9-]+)\b/g;

    for (const file of srcFiles) {
      const content = fs.readFileSync(file, "utf-8");
      let match: RegExpExecArray | null;
      while ((match = varRegex.exec(content)) !== null) {
        // Skip dynamic/optional runtime overrides set inline via style props
        if (
          match[1].startsWith("--grok-bot-mobile-") ||
          match[1] === "--grok-bot-system-agent-pill" ||
          match[1] === "--grok-bot-system-agent-ink" ||
          match[1] === "--grok-bot-agent-avatar-size"
        ) {
          continue;
        }
        referencedTokens.add(match[1]);
      }
    }

    const allCss = fs
      .readFileSync(path.join(WEB_SRC_DIR, "styles/baby-grok-bot.css"), "utf-8") +
      "\n" +
      themesCss;

    for (const token of referencedTokens) {
      expect(allCss, `Missing CSS variable definition for ${token}`).toContain(`${token}:`);
    }
  });

  it("renders ConnectPhoneModal with frosted glass surface and supports Escape + backdrop close", async () => {
    vi.spyOn(antigravityApi, "getPairingInfo").mockResolvedValue({
      pin: "782926",
      bootstrapToken: "tok-123",
      endpoints: {
        port: 4180,
        lanIp: "192.168.0.109",
        selectedInterface: "en0",
        localHostName: "Jeffs-MacBook-Air.local",
        ipUrl: "http://192.168.0.109:4180",
        mDnsUrl: "http://Jeffs-MacBook-Air.local:4180",
        tailscaleUrl: null,
        pairingUrl: "http://192.168.0.109:4180/?pair=tok-123",
      },
    });
    vi.spyOn(antigravityApi, "getHealth").mockResolvedValue({
      ok: true,
      pid: 123,
      uptimeSec: 10,
      rssMb: 17.5,
      agyVersion: "2.0.0",
      activeWorkers: 0,
      maxConcurrentWorkers: 2,
      workerIdleTimeoutMs: 60000,
      memoryHeadroomMb: 2000,
      minMemoryHeadroomMb: 512,
    });

    const onClose = vi.fn();
    render(<ConnectPhoneModal onClose={onClose} open={true} />);

    await waitFor(() => {
      expect(screen.getByText("782926")).toBeTruthy();
    });

    const dialog = screen.getByRole("dialog");
    expect(dialog.className).toContain("backdrop-blur");
    const card = dialog.querySelector("[data-modal-card]") as HTMLElement | null;
    expect(card).toBeTruthy();
    expect(card?.className).toContain("backdrop-blur");

    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.click(dialog);
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});

describe("Step 2: Free CDN Lucide Icon Engine", () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.restoreAllMocks();
  });

  it("loads Lucide SVGs from CDN, sanitizes scripts, caches in localStorage, and falls back offline", async () => {
    const {
      sanitizeLucideSvg,
      clearIconCacheForTests,
    } = await import("../src/lib/icons/iconRegistry");
    clearIconCacheForTests();

    const sanitized = sanitizeLucideSvg(
      `<svg viewBox="0 0 24 24" onload="alert(1)"><script>evil()</script><circle cx="12" cy="12" r="3" onclick="hack()" /></svg>`,
    );
    expect(sanitized).toBeTruthy();
    expect(sanitized).not.toContain("script");
    expect(sanitized).not.toContain("onload");
    expect(sanitized).not.toContain("onclick");
    expect(sanitized).toContain("<circle");

    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      text: async () =>
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M12 2v20" /></svg>`,
    } as Response);

    const { rerender } = render(<GrokBotIcon name="gear" size={16} />);
    await waitFor(() => {
      const el = document.querySelector('[data-grok-bot-icon="gear"]');
      expect(el?.getAttribute("data-icon-source")).toBe("cdn");
    });
    expect(window.localStorage.getItem("agybot-lucide-cache-v1")).toContain("settings");
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Offline / fetch failure fallback
    clearIconCacheForTests();
    window.localStorage.clear();
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("offline"));
    rerender(<GrokBotIcon name="search" size={16} />);
    await waitFor(() => {
      const el = document.querySelector('[data-grok-bot-icon="search"]');
      expect(el?.getAttribute("data-icon-source")).toBe("fallback");
      expect(el?.tagName.toLowerCase()).toBe("svg");
      expect(el?.children.length).toBeGreaterThan(0);
    });
  });
});

describe("Step 3: Sidebar Pin Bleed & Minimized Rail Invariants", () => {
  it("does not apply --grok-bot-current-agent-accent left border to [data-pinned] rows in v1-fixes.css", () => {
    const v1Css = fs.readFileSync(
      path.join(WEB_SRC_DIR, "styles/v1-fixes.css"),
      "utf-8",
    );
    expect(v1Css).not.toMatch(
      /\.baby-grok-bot-agent-row\[data-pinned\][\s\S]*?--grok-bot-current-agent-accent/,
    );
  });

  it("renders a neutral pin icon on pinned bots and a uniform deduplicated rail when collapsed", () => {
    const content: GrokBotContent = {
      appName: "Antigravity Bot",
      viewer: { name: "You", initials: "YO" },
      replies: [],
      settings: [],
      agents: [
        {
          agent: {
            id: "assistant",
            name: "Assistant",
            hue: "cobalt",
            isPinned: true,
            lastEntry: { kind: "text", text: "Hello" },
            lastActivityAt: 2000,
            hasUnread: false,
            isRunning: false,
            isComposingMessage: false,
            status: null,
            isGroup: false,
            memberIds: [],
          },
          transcript: [],
        },
        {
          agent: {
            id: "builder",
            name: "Builder",
            hue: "emerald",
            isPinned: false,
            lastEntry: null,
            lastActivityAt: 1000,
            hasUnread: false,
            isRunning: false,
            isComposingMessage: false,
            status: null,
            isGroup: false,
            memberIds: [],
          },
          transcript: [],
        },
      ],
    };

    render(
      <GrokBotStoreProvider activeAgentId="builder" content={content}>
        <Sidebar />
      </GrokBotStoreProvider>,
    );

    // Expanded: pinned row should show neutral pin icon, and footer should NOT duplicate '+'
    const pinnedRow = screen.getByRole("button", { name: /Assistant/i });
    expect(pinnedRow.querySelector('[data-grok-bot-icon="pin"]')).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Open private chat" })).toBeNull();

    // Collapse sidebar
    fireEvent.click(screen.getByRole("button", { name: "Collapse sidebar" }));

    const aside = screen.getByRole("complementary", { name: "Agents" });
    expect(aside.getAttribute("data-collapsed")).toBe("true");
    // No cramped "A" monogram badge
    expect(aside.querySelector(".baby-grok-bot-sidebar-header__lead")).toBeNull();

    // Header has Expand, Search, New (+); Footer has Connect Phone, Settings
    expect(screen.getByRole("button", { name: "Expand sidebar" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Search chats" })).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Open chat or create bot or group" }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Connect iPhone / PWA" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Open agent settings" })).toBeTruthy();
  });
});
