import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");
const AUDIT_DIR = path.join(ROOT_DIR, ".ui-audit");
const WEB_DIST_DIR = path.join(ROOT_DIR, "web/dist");
const CHROME_BIN = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

class CdpClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.events = new Map();
  }

  async connect() {
    await new Promise((resolve, reject) => {
      this.ws.addEventListener("open", resolve, { once: true });
      this.ws.addEventListener("error", reject, { once: true });
    });
    this.ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id) {
        const p = this.pending.get(msg.id);
        if (p) {
          this.pending.delete(msg.id);
          if (msg.error) p.reject(new Error(msg.error.message));
          else p.resolve(msg.result);
        }
      } else if (msg.method) {
        const handlers = this.events.get(msg.method);
        if (handlers) {
          for (const h of handlers) h(msg.params);
        }
      }
    });
  }

  on(method, fn) {
    if (!this.events.has(method)) this.events.set(method, new Set());
    this.events.get(method).add(fn);
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval(expression) {
    const res = await this.send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(
        `Page eval error: ${res.exceptionDetails.text ?? JSON.stringify(res.exceptionDetails)}`,
      );
    }
    return res.result?.value;
  }

  async screenshot(name) {
    const { data } = await this.send("Page.captureScreenshot", {
      format: "png",
    });
    const outPath = path.join(AUDIT_DIR, `${name}.png`);
    fs.writeFileSync(outPath, Buffer.from(data, "base64"));
    return outPath;
  }

  close() {
    this.ws.close();
  }
}

async function launchChrome(userDataDir) {
  const proc = spawn(
    CHROME_BIN,
    [
      "--headless=new",
      "--remote-debugging-port=0",
      `--user-data-dir=${userDataDir}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-gpu",
      "--window-size=1280,800",
      "about:blank",
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  );

  const wsUrl = await new Promise((resolve, reject) => {
    let stderr = "";
    const timer = setTimeout(() => {
      reject(new Error(`Timed out waiting for Chrome DevTools WS. stderr:\n${stderr}`));
    }, 15_000);

    proc.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
      const match = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (match) {
        clearTimeout(timer);
        resolve(match[1]);
      }
    });
    proc.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`Chrome exited early (${code}). stderr:\n${stderr}`));
    });
  });

  // Fetch page target WS url
  const parsed = new URL(wsUrl);
  const targetsRes = await fetch(`http://${parsed.host}/json/list`);
  const targets = await targetsRes.json();
  const pageTarget = targets.find((t) => t.type === "page") ?? targets[0];
  assert(pageTarget?.webSocketDebuggerUrl, "No CDP page target found");

  return { proc, pageWsUrl: pageTarget.webSocketDebuggerUrl };
}

async function main() {
  assert(fs.existsSync(WEB_DIST_DIR), "web/dist missing. Run `npm run build` first.");
  assert(fs.existsSync(CHROME_BIN), `Google Chrome not found at ${CHROME_BIN}`);

  fs.mkdirSync(AUDIT_DIR, { recursive: true });
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "agybot-ui-audit-"));
  const chromeUserDir = path.join(tmpDir, "chrome");
  fs.mkdirSync(chromeUserDir, { recursive: true });

  // Dynamic import compiled server modules
  const { ApprovalBroker } = await import("../server/dist/server/src/acp/approvalBroker.js");
  const { ModelCatalogService } = await import("../server/dist/server/src/acp/modelCatalog.js");
  const { AgyWorkerPool } = await import("../server/dist/server/src/acp/workerPool.js");
  const { PairingAuthService } = await import("../server/dist/server/src/auth/pairingAuth.js");
  const { MemoryGovernor } = await import("../server/dist/server/src/capacity/memoryGovernor.js");
  const { BotDatabase } = await import("../server/dist/server/src/db/database.js");
  const { createAppServer } = await import("../server/dist/server/src/http/server.js");

  const db = new BotDatabase(path.join(tmpDir, "db.sqlite"), path.join(tmpDir, "ws"));
  const now = Date.now();
  db.upsertTranscriptEntry({
    id: "audit-u-1",
    botId: "assistant",
    kind: "message",
    timestampMs: now - 60_000,
    payload: { role: "user", content: "Hi! What are your abilities?" },
  });
  db.upsertTranscriptEntry({
    id: "audit-a-1",
    botId: "assistant",
    kind: "send-message",
    timestampMs: now - 30_000,
    payload: {
      content:
        "Hi! I'm **Assistant**, running on Antigravity Bot. I can write code, audit UI contrast, and read replies aloud in a natural human browser voice.",
    },
  });
  db.updateBot("assistant", {
    lastEntryText: "Hi! I'm Assistant, running on Antigravity Bot.",
    lastActivityAt: now - 30_000,
  });

  const auth = new PairingAuthService(path.join(tmpDir, "pairing.json"));
  const approvalBroker = new ApprovalBroker();
  const memoryGovernor = new MemoryGovernor(512, () => "page size of 16384 bytes\nPages free: 50000.");
  const workerPool = new AgyWorkerPool({ db, approvalBroker, memoryGovernor });
  const modelCatalog = new ModelCatalogService("echo");

  const server = createAppServer({
    db,
    auth,
    workerPool,
    approvalBroker,
    modelCatalog,
    memoryGovernor,
    port: 0,
    webDistDir: WEB_DIST_DIR,
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  let chromeProc = null;
  let cdp = null;
  const report = { passed: true, checks: [], errors: [], screenshots: [] };

  const recordCheck = (name, ok, detail = "") => {
    report.checks.push({ name, ok, detail });
    if (!ok) {
      report.passed = false;
      console.error(`❌ FAIL: ${name} — ${detail}`);
    } else {
      console.log(`✅ PASS: ${name}${detail ? ` (${detail})` : ""}`);
    }
  };

  try {
    const launched = await launchChrome(chromeUserDir);
    chromeProc = launched.proc;
    cdp = new CdpClient(launched.pageWsUrl);
    await cdp.connect();

    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    await cdp.send("Network.enable");
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 390,
      height: 844,
      deviceScaleFactor: 2,
      mobile: true,
    });

    const pageErrors = [];
    cdp.on("Runtime.exceptionThrown", (params) => {
      pageErrors.push(params.exceptionDetails?.text ?? "Runtime exception");
    });

    // 0. Unauthenticated Pairing Screen Audit (Light & Onyx at 393x852)
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 393,
      height: 852,
      deviceScaleFactor: 3,
      mobile: true,
    });
    await cdp.send("Network.setExtraHTTPHeaders", {
      headers: { "X-Forwarded-For": "192.168.0.50" },
    });
    await cdp.send("Page.navigate", { url: baseUrl });
    await cdp.eval(`new Promise((resolve) => {
      const check = () => document.querySelector('[data-pairing-screen]') ? resolve(true) : setTimeout(check, 50);
      check();
    })`);
    await cdp.eval(`
      localStorage.setItem("baby-grok-bot-theme", "cursor-light");
      location.reload();
    `);
    await new Promise((r) => setTimeout(r, 300));
    await cdp.eval(`new Promise((resolve) => {
      const check = () => document.querySelector('[data-pairing-screen]') ? resolve(true) : setTimeout(check, 50);
      check();
    })`);
    await new Promise((r) => setTimeout(r, 250));

    const checkPairingContrast = async () => cdp.eval(`(() => {
      const parseColor = (s) => {
        const m = s.match(/rgba?\\(([^)]+)\\)/);
        if (!m) return [0, 0, 0, 1];
        const parts = m[1].split(/[\\s,/]+/).filter(Boolean).map(Number);
        return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0, parts[3] ?? 1];
      };
      const lum = ([r, g, b]) => {
        const f = (c) => {
          const v = c / 255;
          return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
        };
        return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
      };
      const composite = (fg, bg) => [
        fg[0] * fg[3] + bg[0] * (1 - fg[3]),
        fg[1] * fg[3] + bg[1] * (1 - fg[3]),
        fg[2] * fg[3] + bg[2] * (1 - fg[3]),
        1,
      ];
      const contrastRatio = (fgStr, bgStr, fallbackBg = [252, 252, 252, 1]) => {
        const rawBg = parseColor(bgStr);
        const bg = rawBg[3] < 1 ? composite(rawBg, fallbackBg) : rawBg;
        const rawFg = parseColor(fgStr);
        const fg = rawFg[3] < 1 ? composite(rawFg, bg) : rawFg;
        const l1 = lum(fg), l2 = lum(bg);
        return Number(((Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)).toFixed(2));
      };

      const whiteToken = getComputedStyle(document.documentElement).getPropertyValue('--color-white').trim();
      const screen = document.querySelector('[data-pairing-screen]');
      const card = document.querySelector('[data-pairing-card]');
      const h1 = card?.querySelector('h1');
      const sub = card?.querySelector('p');
      const input = card?.querySelector('input');
      const btn = card?.querySelector('button[type="submit"]');
      if (!screen || !card || !h1 || !sub || !input || !btn) return { ok: false, reason: 'missing pairing elements' };

      const pageBg = parseColor(getComputedStyle(screen).backgroundColor);
      const cardBgStr = getComputedStyle(card).backgroundColor;
      const cardBgComp = composite(parseColor(cardBgStr), pageBg);
      const inputBg = getComputedStyle(input).backgroundColor;
      const btnBg = getComputedStyle(btn).backgroundColor;
      const h1C = contrastRatio(getComputedStyle(h1).color, cardBgStr, pageBg);
      const subC = contrastRatio(getComputedStyle(sub).color, cardBgStr, pageBg);
      const inputC = contrastRatio(getComputedStyle(input).color, inputBg, cardBgComp);
      const btnC = contrastRatio(getComputedStyle(btn).color, btnBg, cardBgComp);

      return {
        ok: (whiteToken === '#fff' || whiteToken === '#ffffff') && h1C >= 4.5 && subC >= 4.5 && inputC >= 4.5 && btnC >= 4.5,
        whiteToken,
        h1C,
        subC,
        inputC,
        btnC,
      };
    })()`);

    const pairingLight = await checkPairingContrast();
    recordCheck("Pairing Screen Light Mode (--color-white intact & WCAG AA contrast)", pairingLight.ok, JSON.stringify(pairingLight));
    report.screenshots.push(await cdp.screenshot("mobile-pairing-light"));

    await cdp.eval(`document.querySelector('.baby-grok-bot-pairing-theme-toggle')?.click()`);
    await new Promise((r) => setTimeout(r, 250));
    const pairingDark = await checkPairingContrast();
    recordCheck("Pairing Screen Onyx Dark Mode (WCAG AA contrast)", pairingDark.ok, JSON.stringify(pairingDark));
    report.screenshots.push(await cdp.screenshot("mobile-pairing-onyx"));

    // Restore localhost direct mode for authenticated desktop & mobile checks
    await cdp.send("Network.setExtraHTTPHeaders", { headers: {} });
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 1280,
      height: 800,
      deviceScaleFactor: 2,
      mobile: false,
    });

    await cdp.send("Page.navigate", { url: baseUrl });
    await cdp.eval(`new Promise((resolve) => {
      const check = () => document.querySelector('.baby-grok-bot-sidebar') ? resolve(true) : setTimeout(check, 50);
      check();
    })`);

    // Set theme to antigravity-onyx cleanly
    await cdp.eval(`
      localStorage.setItem("baby-grok-bot-theme", "antigravity-onyx");
      location.reload();
    `);
    await new Promise((r) => setTimeout(r, 300));
    await cdp.eval(`new Promise((resolve) => {
      const check = () => document.querySelector('.baby-grok-bot-sidebar') ? resolve(true) : setTimeout(check, 50);
      check();
    })`);
    await new Promise((r) => setTimeout(r, 400));

    // 1. Verify icons & basic desktop expanded state
    const iconAudit = await cdp.eval(`(() => {
      const icons = Array.from(document.querySelectorAll('[data-grok-bot-icon]'));
      const broken = icons.filter((el) => {
        const rect = el.getBoundingClientRect();
        const visible = el.getClientRects().length > 0;
        return el.children.length === 0 || (visible && rect.width === 0 && rect.height === 0);
      });
      return { total: icons.length, broken: broken.map(b => b.getAttribute('data-grok-bot-icon')) };
    })()`);
    recordCheck(
      "Icons rendered non-empty",
      iconAudit.total > 0 && iconAudit.broken.length === 0,
      `${iconAudit.total} icons checked`,
    );

    report.screenshots.push(await cdp.screenshot("desktop-expanded-onyx"));

    // 1b. Message action bars: normal flow, clickable, and Speak omitted on user messages
    const desktopActionsCheck = await cdp.eval(`(() => {
      const userEntry = document.querySelector('.baby-grok-bot-entry[data-role="user"]');
      const agentEntry = document.querySelector('.baby-grok-bot-entry[data-role="agent"]');
      if (!userEntry || !agentEntry) return { ok: false, reason: 'missing entries' };
      const userSpeak = userEntry.querySelector('.baby-grok-bot-message-action--speak');
      const agentSpeak = agentEntry.querySelector('.baby-grok-bot-message-action--speak');
      const agentToolbar = agentEntry.querySelector('.baby-grok-bot-message-actions');
      if (!agentToolbar) return { ok: false, reason: 'missing agent toolbar' };
      const cs = getComputedStyle(agentToolbar);
      const btns = Array.from(agentToolbar.querySelectorAll('.baby-grok-bot-message-action'));
      const btnHeights = btns.map(b => Math.round(b.getBoundingClientRect().height));
      return {
        ok: !userSpeak && Boolean(agentSpeak) && cs.position !== 'absolute' && parseFloat(cs.opacity) >= 0.6 && cs.pointerEvents === 'auto' && btnHeights.every(h => h >= 28),
        userHasSpeak: Boolean(userSpeak),
        agentHasSpeak: Boolean(agentSpeak),
        position: cs.position,
        opacity: cs.opacity,
        pointerEvents: cs.pointerEvents,
        btnHeights,
      };
    })()`);
    recordCheck(
      "Desktop message actions in normal flow, clickable, and Speak omitted on user messages",
      desktopActionsCheck.ok,
      JSON.stringify(desktopActionsCheck),
    );

    // 2. Bot Switch Pin Bleed Check (Assistant vs Builder)
    const assistantBefore = await cdp.eval(`(() => {
      const row = document.querySelector('.baby-grok-bot-agent-row[data-pinned]');
      if (!row) return null;
      const cs = getComputedStyle(row);
      return { boxShadow: cs.boxShadow, borderLeftColor: cs.borderLeftColor };
    })()`);

    await cdp.eval(`(() => {
      const rows = Array.from(document.querySelectorAll('.baby-grok-bot-agent-row'));
      const builder = rows.find((r) => r.textContent?.includes('Builder'));
      builder?.click();
    })()`);
    await new Promise((r) => setTimeout(r, 350));

    const assistantAfter = await cdp.eval(`(() => {
      const row = document.querySelector('.baby-grok-bot-agent-row[data-pinned]');
      if (!row) return null;
      const cs = getComputedStyle(row);
      return { boxShadow: cs.boxShadow, borderLeftColor: cs.borderLeftColor };
    })()`);

    recordCheck(
      "Pinned Assistant row has zero color bleed on bot switch",
      assistantBefore !== null &&
        assistantAfter !== null &&
        assistantBefore.boxShadow === assistantAfter.boxShadow &&
        assistantBefore.boxShadow === "none",
      `boxShadow=${assistantAfter?.boxShadow}`,
    );

    // Switch back to Assistant for remaining screenshots
    await cdp.eval(`(() => {
      const rows = Array.from(document.querySelectorAll('.baby-grok-bot-agent-row'));
      const assistant = rows.find((r) => r.textContent?.includes('Assistant'));
      assistant?.click();
    })()`);
    await new Promise((r) => setTimeout(r, 250));

    // 3. Collapsed Sidebar Rail Check
    await cdp.eval(`document.querySelector('button[aria-label="Collapse sidebar"]')?.click()`);
    await new Promise((r) => setTimeout(r, 350));

    const railCheck = await cdp.eval(`(() => {
      const aside = document.querySelector('.baby-grok-bot-sidebar');
      if (!aside) return { ok: false, reason: 'no aside' };
      const asideRect = aside.getBoundingClientRect();
      const buttons = Array.from(aside.querySelectorAll('.baby-grok-bot-sidebar-header__action, .baby-grok-bot-sidebar-footer__action'));
      const rects = buttons.map((b) => {
        const r = b.getBoundingClientRect();
        return { label: b.getAttribute('aria-label'), x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), right: Math.round(r.right) };
      });
      const clipped = rects.filter((r) => r.w !== 34 || r.h !== 34 || r.right > asideRect.right + 1 || r.x < asideRect.left - 1);
      let overlap = false;
      for (let i = 0; i < rects.length; i++) {
        for (let j = i + 1; j < rects.length; j++) {
          const a = rects[i], b = rects[j];
          if (!(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y)) {
            overlap = true;
          }
        }
      }
      return {
        ok: aside.scrollWidth <= aside.clientWidth + 1 && clipped.length === 0 && !overlap && rects.length === 5,
        count: rects.length,
        clipped,
        overlap,
        scrollWidth: aside.scrollWidth,
        clientWidth: aside.clientWidth,
      };
    })()`);
    recordCheck(
      "Collapsed sidebar rail uniform 34x34 buttons with zero clipping/overlap",
      railCheck.ok,
      JSON.stringify(railCheck),
    );
    report.screenshots.push(await cdp.screenshot("desktop-collapsed-onyx"));

    // 4. ConnectPhoneModal Frosted Glass & Contrast Check
    await cdp.eval(`document.querySelector('button[aria-label="Connect iPhone / PWA"]')?.click()`);
    await new Promise((r) => setTimeout(r, 450));

    const modalCheck = await cdp.eval(`(() => {
      const card = document.querySelector('[data-modal-card]');
      if (!card) return { ok: false, reason: 'modal card missing' };
      const title = card.querySelector('h2');
      const cardBg = getComputedStyle(card).backgroundColor;
      const titleColor = title ? getComputedStyle(title).color : '';
      const backdrop = getComputedStyle(card).backdropFilter || getComputedStyle(card).webkitBackdropFilter;

      const parseRgba = (s) => {
        const m = s.match(/rgba?\\(([^)]+)\\)/);
        if (!m) return [0, 0, 0, 1];
        const parts = m[1].split(/[\\s,/]+/).filter(Boolean).map(Number);
        return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0, parts[3] ?? 1];
      };
      const lum = ([r, g, b]) => {
        const f = (c) => {
          const v = c / 255;
          return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
        };
        return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
      };
      const bg = parseRgba(cardBg);
      const fg = parseRgba(titleColor);
      // Composite semi-transparent card over dark modal backdrop (~#090a0e)
      const compBg = [bg[0] * bg[3] + 9 * (1 - bg[3]), bg[1] * bg[3] + 10 * (1 - bg[3]), bg[2] * bg[3] + 14 * (1 - bg[3])];
      const l1 = lum(fg), l2 = lum(compBg);
      const contrast = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
      return { ok: bg[3] >= 0.75 && contrast >= 4.5 && backdrop !== 'none', contrast: Number(contrast.toFixed(2)), cardBg, titleColor, backdrop };
    })()`);
    recordCheck(
      "ConnectPhoneModal frosted glass & WCAG AA contrast",
      modalCheck.ok,
      JSON.stringify(modalCheck),
    );
    report.screenshots.push(await cdp.screenshot("desktop-modal-onyx"));

    // Close modal via Escape
    await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape" });
    await new Promise((r) => setTimeout(r, 200));

    // Expand sidebar again and open Settings
    await cdp.eval(`document.querySelector('button[aria-label="Expand sidebar"]')?.click()`);
    await new Promise((r) => setTimeout(r, 250));
    await cdp.eval(`document.querySelector('button[aria-label="Open agent settings"]')?.click()`);
    await new Promise((r) => setTimeout(r, 350));

    // Verify all Antigravity themes & Voice Settings render
    const settingsCheck = await cdp.eval(`(() => {
      const opts = document.querySelectorAll('.baby-grok-bot-shell [data-theme-option]').length;
      const voiceSelect = Boolean(document.querySelector('.baby-grok-bot-shell select[aria-label="Browser voice"]'));
      return { ok: opts === 6 && voiceSelect, opts, voiceSelect };
    })()`);
    recordCheck(
      "Settings renders 6 Antigravity themes + Browser Voice select",
      settingsCheck.ok,
      JSON.stringify(settingsCheck),
    );
    report.screenshots.push(await cdp.screenshot("desktop-settings-onyx"));

    // Cycle Tokyo Night theme and capture screenshot
    await cdp.eval(`document.querySelector('[data-theme-option="antigravity-tokyo-night"]')?.click()`);
    await new Promise((r) => setTimeout(r, 250));
    const tokyoAttr = await cdp.eval(`document.documentElement.dataset.theme`);
    recordCheck("Theme switches root data-theme cleanly", tokyoAttr === "antigravity-tokyo-night", tokyoAttr);
    report.screenshots.push(await cdp.screenshot("desktop-tokyo-night"));

    // 5. Mobile Viewports: Home Hub (393x852 Onyx & Light, 375x667 SE), Empty Chat, Active Chat
    await cdp.eval(`document.querySelector('[data-theme-option="antigravity-onyx"]')?.click()`);
    await cdp.eval(`document.querySelector('button[aria-label="Close agent settings"]')?.click()`);
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 393,
      height: 852,
      deviceScaleFactor: 3,
      mobile: true,
    });
    await new Promise((r) => setTimeout(r, 400));

    // Close mobile settings if still open
    await cdp.eval(`document.querySelector('button[aria-label="Close settings"]')?.click()`);
    await new Promise((r) => setTimeout(r, 250));

    const checkMobileHome = async () => cdp.eval(`(() => {
      const overflow = document.documentElement.scrollWidth > window.innerWidth + 1;
      const hub = document.querySelector('.baby-grok-bot-mobile-hub');
      const header = hub?.querySelector('.baby-grok-bot-mobile-hub__header');
      const cards = Array.from(hub?.querySelectorAll('.baby-grok-bot-mobile-card') ?? []);
      const quickStart = hub?.querySelector('.baby-grok-bot-mobile-quickstart');
      const dock = hub?.querySelector('.baby-grok-bot-mobile-dock');
      const dockBtns = Array.from(dock?.querySelectorAll('button') ?? []);
      const profileBtn = header?.querySelector('button[aria-label$="profile"]');
      const minTouch = [profileBtn, ...dockBtns].filter(Boolean).every(el => {
        const r = el.getBoundingClientRect();
        return r.width >= 44 && r.height >= 44;
      });
      const rawMarkdown = cards.some(c => /\\*\\*/.test(c.textContent ?? ''));
      return {
        ok: !overflow && Boolean(hub) && cards.length >= 2 && !quickStart && Boolean(dock) && minTouch && !rawMarkdown,
        overflow,
        cards: cards.length,
        minTouch,
        rawMarkdown,
        hasQuickStart: Boolean(quickStart),
        vh: window.innerHeight,
      };
    })()`);

    const homeOnyx = await checkMobileHome();
    recordCheck("Mobile Home Hub Onyx (393x852 layout balance, clean previews, NO quick-start, >=44px touch targets)", homeOnyx.ok, JSON.stringify(homeOnyx));
    report.screenshots.push(await cdp.screenshot("mobile-home-onyx"));

    // Open Mobile Settings to test safe-area header, Back button, Done button, and touch targets
    await cdp.eval(`document.querySelector('.baby-grok-bot-mobile-dock button[aria-label="Settings"]')?.click()`);
    await new Promise((r) => setTimeout(r, 350));

    const mobileSettingsCheck = await cdp.eval(`(() => {
      const dialog = document.querySelector('.baby-grok-bot-mobile-settings-dialog');
      if (!dialog) return { ok: false, reason: 'dialog missing' };
      const header = dialog.querySelector('.baby-grok-bot-mobile-settings-header');
      const backBtn = dialog.querySelector('button[aria-label="Back to main menu"]');
      const doneBtn = dialog.querySelector('button[aria-label="Done"]');
      const title = dialog.querySelector('h2');
      const headerRect = header?.getBoundingClientRect();
      const backRect = backBtn?.getBoundingClientRect();
      const doneRect = doneBtn?.getBoundingClientRect();
      const ok = Boolean(header && backBtn && doneBtn && title && headerRect && headerRect.height >= 56 && backRect && backRect.height >= 44 && doneRect && doneRect.height >= 44);
      return {
        ok,
        headerHeight: headerRect ? Math.round(headerRect.height) : 0,
        backHeight: backRect ? Math.round(backRect.height) : 0,
        doneHeight: doneRect ? Math.round(doneRect.height) : 0,
      };
    })()`);
    recordCheck("Mobile Settings Safe-Area Header (height >= 56px, Back/Done >= 44px)", mobileSettingsCheck.ok, JSON.stringify(mobileSettingsCheck));
    report.screenshots.push(await cdp.screenshot("mobile-settings-onyx"));

    // Close Mobile Settings via Back button
    await cdp.eval(`document.querySelector('.baby-grok-bot-mobile-settings-header button[aria-label="Back to main menu"]')?.click()`);
    await new Promise((r) => setTimeout(r, 250));

    // Toggle theme via bottom dock button to verify Light mode on Mobile Home
    await cdp.eval(`document.querySelector('.baby-grok-bot-mobile-dock button[aria-label*="light theme"]')?.click()`);
    await new Promise((r) => setTimeout(r, 250));
    const homeLight = await checkMobileHome();
    recordCheck("Mobile Home Hub Light Mode (393x852)", homeLight.ok, JSON.stringify(homeLight));
    report.screenshots.push(await cdp.screenshot("mobile-home-light"));

    // Switch back to Onyx and verify iPhone SE (375x667)
    await cdp.eval(`document.querySelector('.baby-grok-bot-mobile-dock button[aria-label*="dark theme"]')?.click()`);
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 375,
      height: 667,
      deviceScaleFactor: 2,
      mobile: true,
    });
    await new Promise((r) => setTimeout(r, 300));
    const homeSe = await checkMobileHome();
    recordCheck("Mobile Home Hub iPhone SE (375x667 compact density)", homeSe.ok, JSON.stringify(homeSe));
    report.screenshots.push(await cdp.screenshot("mobile-home-se-onyx"));

    // Back to 393x852 for Empty Chat (Builder) and Active Chat (Assistant)
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 393,
      height: 852,
      deviceScaleFactor: 3,
      mobile: true,
    });
    await new Promise((r) => setTimeout(r, 250));

    await cdp.eval(`(() => {
      const btn = Array.from(document.querySelectorAll('.baby-grok-bot-mobile-card')).find(b => b.textContent?.includes('Builder'));
      btn?.click();
    })()`);
    await new Promise((r) => setTimeout(r, 300));

    const emptyChatCheck = await cdp.eval(`(() => {
      const hero = document.querySelector('[data-mobile-empty-hero]');
      const starters = hero?.querySelectorAll('button') ?? [];
      const textbox = document.querySelector('.baby-grok-bot-mobile-chat-screen [role="textbox"]');
      return {
        ok: Boolean(hero) && starters.length === 0 && Boolean(textbox),
        heroFound: Boolean(hero),
        startersCount: starters.length,
      };
    })()`);
    recordCheck("Mobile Empty Chat welcome hero without starter prompt chips (Builder)", emptyChatCheck.ok, JSON.stringify(emptyChatCheck));
    report.screenshots.push(await cdp.screenshot("mobile-chat-empty-onyx"));

    // Back to list then open Assistant active chat
    await cdp.eval(`document.querySelector('.baby-grok-bot-mobile-chat-screen button[aria-label="Back to chats"]')?.click()`);
    await new Promise((r) => setTimeout(r, 250));
    await cdp.eval(`(() => {
      const btn = Array.from(document.querySelectorAll('.baby-grok-bot-mobile-card')).find(b => b.textContent?.includes('Assistant'));
      btn?.click();
    })()`);
    await new Promise((r) => setTimeout(r, 350));

    const mobileCheck = await cdp.eval(`(() => {
      const overflow = document.documentElement.scrollWidth > window.innerWidth + 1;
      const mobileRoot = document.querySelector('[data-grok-bot-mobile-app]');
      const agentEntry = mobileRoot?.querySelector('.baby-grok-bot-entry[data-role="agent"]');
      const userEntry = mobileRoot?.querySelector('.baby-grok-bot-entry[data-role="user"]');
      const speakBtn = agentEntry?.querySelector('.baby-grok-bot-message-action--speak');
      const copyBtn = agentEntry?.querySelector('button[aria-label="Copy message"]');
      const moreBtn = agentEntry?.querySelector('button[aria-label="More message actions"]');
      const userSpeak = userEntry?.querySelector('.baby-grok-bot-message-action--speak');
      const heights = [speakBtn, copyBtn, moreBtn].filter(Boolean).map(el => Math.round(el.getBoundingClientRect().height));
      return {
        ok: !overflow && !userSpeak && Boolean(speakBtn) && Boolean(copyBtn) && Boolean(moreBtn) && heights.every(h => h >= 34),
        overflow,
        userHasSpeak: Boolean(userSpeak),
        heights,
      };
    })()`);
    recordCheck("Mobile chat layout, Speak/Copy/... visibility & touch targets", mobileCheck.ok, JSON.stringify(mobileCheck));
    report.screenshots.push(await cdp.screenshot("mobile-chat-onyx"));

    recordCheck("Zero uncaught page/console exceptions", pageErrors.length === 0, `${pageErrors.length} errors`);
    report.errors = pageErrors;
  } finally {
    cdp?.close();
    if (chromeProc) {
      chromeProc.kill("SIGTERM");
      await new Promise((r) => setTimeout(r, 300));
      try {
        chromeProc.kill("SIGKILL");
      } catch {
        // Ignore if already exited
      }
    }
    await workerPool.shutdownAll();
    await new Promise((r) => server.close(() => r()));
    db.close();
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // Ignore transient lock files
    }
  }

  fs.writeFileSync(path.join(AUDIT_DIR, "report.json"), JSON.stringify(report, null, 2));
  if (!report.passed) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
