import { useState, type FormEvent } from "react";
import { antigravityApi } from "../../lib/api/antigravityClient";
import {
  isDarkTheme,
  resolveThemeValue,
  syncDocumentTheme,
} from "../../lib/theme";
import type { BabyGrokBotTheme } from "../../lib/types";
import { GrokBotIcon } from "./GrokBotIcon";

const THEME_STORAGE_KEY = "baby-grok-bot-theme";

function readInitialTheme(): BabyGrokBotTheme {
  try {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY) as BabyGrokBotTheme | null;
    if (stored) return stored;
  } catch {
    // Ignore storage errors
  }
  return "auto";
}

export function PairingLockScreen({
  onPaired,
  initialError,
}: {
  onPaired: () => void;
  initialError?: string | null;
}) {
  const [pin, setPin] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(initialError ?? null);
  const [theme, setTheme] = useState<BabyGrokBotTheme>(readInitialTheme);

  const systemDark =
    typeof window !== "undefined" &&
    Boolean(window.matchMedia?.("(prefers-color-scheme: dark)").matches);
  const resolvedTheme = resolveThemeValue(theme, systemDark);
  const dark = isDarkTheme(resolvedTheme);

  const toggleTheme = () => {
    const next = dark ? "cursor-light" : "antigravity-onyx";
    setTheme(next);
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, next);
    } catch {
      // Ignore storage errors
    }
    syncDocumentTheme(next);
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!pin.trim() || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      await antigravityApi.pairWithPin(pin.trim());
      onPaired();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Pairing failed");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="baby-grok-bot-pairing-screen relative flex min-h-dvh w-full items-center justify-center bg-[var(--grok-bot-bg-editor)] p-6 text-[color:var(--cursor-text-primary)]"
      data-pairing-screen=""
      data-theme={resolvedTheme}
    >
      <button
        aria-label={dark ? "Switch to light theme" : "Switch to dark theme"}
        className="baby-grok-bot-pairing-theme-toggle absolute top-4 right-4 flex size-11 items-center justify-center rounded-full border border-[var(--grok-bot-border-default)] bg-[var(--grok-bot-bg-elevated)] text-[color:var(--cursor-text-secondary)] shadow-sm backdrop-blur-xl transition hover:text-[color:var(--cursor-text-primary)]"
        onClick={toggleTheme}
        title={dark ? "Switch to light theme" : "Switch to dark theme"}
        type="button"
      >
        <GrokBotIcon name={dark ? "sun" : "moon"} size={17} />
      </button>

      <form
        className="w-full max-w-sm rounded-3xl border border-[var(--grok-bot-border-default)] bg-[var(--grok-bot-bg-elevated)] p-6 shadow-2xl backdrop-blur-xl"
        data-pairing-card=""
        onSubmit={(e) => void submit(e)}
      >
        <div className="mb-5 flex items-center gap-3.5">
          <div
            aria-hidden="true"
            className="flex size-11 shrink-0 items-center justify-center rounded-2xl bg-[color:color-mix(in_srgb,var(--grok-bot-fill-accent)_16%,transparent)] text-[18px] text-[color:var(--grok-bot-text-accent)]"
          >
            ✦
          </div>
          <div className="min-w-0">
            <h1 className="text-[18px] font-semibold tracking-tight text-[color:var(--cursor-text-primary)]">
              Antigravity Bot
            </h1>
            <p className="text-[13px] text-[color:var(--cursor-text-secondary)]">
              Pair this device with your Mac
            </p>
          </div>
        </div>

        <label className="block text-[12px] font-medium text-[color:var(--cursor-text-secondary)]">
          6-Digit Pairing PIN
          <input
            aria-label="6-Digit Pairing PIN"
            autoComplete="one-time-code"
            autoFocus
            className="mt-2 h-13 w-full rounded-xl border border-[var(--grok-bot-border-default)] bg-[var(--grok-bot-bg-tertiary)] px-4 text-center font-mono text-[22px] tracking-[0.35em] text-[color:var(--cursor-text-primary)] outline-none placeholder:text-[color:var(--cursor-text-tertiary)] focus:border-[var(--grok-bot-fill-accent)]"
            inputMode="numeric"
            maxLength={6}
            onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 6))}
            placeholder="000000"
            value={pin}
          />
        </label>

        {error ? (
          <p className="mt-3 rounded-xl bg-[color:color-mix(in_srgb,var(--grok-bot-text-danger)_14%,transparent)] px-3 py-2 text-[12px] font-medium text-[color:var(--grok-bot-text-danger)]">
            {error}
          </p>
        ) : null}

        <button
          className="mt-5 h-12 w-full rounded-xl bg-[var(--grok-bot-fill-accent)] text-[15px] font-semibold text-[color:var(--grok-bot-fill-accent-ink)] transition hover:opacity-90 disabled:opacity-45"
          disabled={pin.length < 6 || submitting}
          type="submit"
        >
          {submitting ? "Pairing..." : "Pair Device"}
        </button>

        <p className="mt-4 text-center text-[12px] leading-relaxed text-[color:var(--cursor-text-tertiary)]">
          Run{" "}
          <code className="rounded bg-[var(--grok-bot-bg-tertiary)] px-1.5 py-0.5 font-mono text-[11px] text-[color:var(--cursor-text-secondary)]">
            agybot pair
          </code>{" "}
          on your Mac or scan the QR code.
        </p>
      </form>
    </div>
  );
}
