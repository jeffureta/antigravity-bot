import { useSyncExternalStore } from "react";

export const VOICE_SETTINGS_STORAGE_KEY = "agybot-browser-voice-settings-v1";

export interface BrowserVoiceSettings {
  voiceURI: string; // "auto" or SpeechSynthesisVoice.voiceURI
  rate: number; // 0.75 - 1.5
  autoRead: boolean;
}

export interface BrowserPlaybackState {
  status: "idle" | "speaking";
  speakingEntryId: string | null;
  speakingAgentId: string | null;
  error: string | null;
}

export interface BrowserVoiceItem {
  voiceURI: string;
  name: string;
  lang: string;
}

export interface BrowserSpeechSnapshot {
  supported: boolean;
  voices: BrowserVoiceItem[];
  settings: BrowserVoiceSettings;
  playback: BrowserPlaybackState;
}

const NOVELTY_VOICE_PATTERN =
  /\b(zarvox|trinoids|fred|albert|bad news|bahh|bells|boing|bubbles|cellos|deranged|good news|hysterical|jester|junior|kathy|organ|pipe organ|princess|ralph|robot|superstar|whisper|wobble|eddy|flo|grandma|grandpa|reed|rocko|sandy|shelley)\b/i;

const DEFAULT_SETTINGS: BrowserVoiceSettings = {
  voiceURI: "auto",
  rate: 1.0,
  autoRead: false,
};

const DEFAULT_PLAYBACK: BrowserPlaybackState = {
  status: "idle",
  speakingEntryId: null,
  speakingAgentId: null,
  error: null,
};

export function isSpeechSynthesisSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    "speechSynthesis" in window &&
    typeof SpeechSynthesisUtterance !== "undefined"
  );
}

export function stripMarkdownForSpeech(markdown: string): string {
  if (!markdown || typeof markdown !== "string") return "";
  return markdown
    .replace(/```[\s\S]*?```/g, " Code block omitted. ")
    .replace(/`([^`\n]+)`/g, "$1")
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, "$1")
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, "$1")
    .replace(/https?:\/\/\S+/g, "")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "")
    .replace(/^\s*\d+\.\s+/gm, "")
    .replace(/^\s*>\s?/gm, "")
    .replace(/(\*\*|__|~~|\*|_)/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function filterHumanVoices(
  voices: readonly SpeechSynthesisVoice[],
): SpeechSynthesisVoice[] {
  return voices.filter((v) => !NOVELTY_VOICE_PATTERN.test(v.name));
}

function scoreHumanVoice(
  voice: SpeechSynthesisVoice,
  preferredLang: string,
): number {
  let score = 0;
  const name = voice.name;
  const lang = (voice.lang || "").toLowerCase();
  const pref = preferredLang.toLowerCase();
  const basePref = pref.split("-")[0];

  if (lang === pref) score += 40;
  else if (basePref && lang.startsWith(basePref)) score += 25;

  if (/\((enhanced|premium)\)/i.test(name)) score += 50;
  if (/\b(natural|neural|siri)\b/i.test(name)) score += 40;
  if (/\b(google|microsoft)\b/i.test(name)) score += 20;
  if (/\b(samantha|alex|daniel|karen|moira|tessa|ava|allison|serena|victoria)\b/i.test(name)) {
    score += 15;
  }
  if (voice.default) score += 5;
  return score;
}

export function selectBestHumanVoice(
  voices: readonly SpeechSynthesisVoice[],
  preferredURI: string = "auto",
  preferredLang: string = typeof navigator !== "undefined" ? navigator.language : "en-US",
): SpeechSynthesisVoice | null {
  const human = filterHumanVoices(voices);
  const pool = human.length > 0 ? human : voices;
  if (pool.length === 0) return null;

  if (preferredURI && preferredURI !== "auto") {
    const exact = pool.find((v) => v.voiceURI === preferredURI);
    if (exact) return exact;
  }

  const sorted = [...pool].sort(
    (a, b) => scoreHumanVoice(b, preferredLang) - scoreHumanVoice(a, preferredLang),
  );
  return sorted[0] ?? null;
}

export function chunkTextForSpeech(text: string, maxChars: number = 220): string[] {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) return [];
  if (clean.length <= maxChars) return [clean];

  const sentences = clean.split(/(?<=[.!?])\s+/);
  const chunks: string[] = [];
  let current = "";

  const pushCurrent = () => {
    if (current.trim()) {
      chunks.push(current.trim());
      current = "";
    }
  };

  for (const sentence of sentences) {
    if (sentence.length > maxChars) {
      pushCurrent();
      const words = sentence.split(/\s+/);
      let line = "";
      for (const word of words) {
        if (word.length > maxChars) {
          if (line) {
            chunks.push(line.trim());
            line = "";
          }
          for (let i = 0; i < word.length; i += maxChars) {
            chunks.push(word.slice(i, i + maxChars));
          }
          continue;
        }
        const candidate = line ? `${line} ${word}` : word;
        if (candidate.length > maxChars) {
          chunks.push(line.trim());
          line = word;
        } else {
          line = candidate;
        }
      }
      if (line.trim()) chunks.push(line.trim());
      continue;
    }

    const candidate = current ? `${current} ${sentence}` : sentence;
    if (candidate.length > maxChars) {
      pushCurrent();
      current = sentence;
    } else {
      current = candidate;
    }
  }
  pushCurrent();
  return chunks;
}

function readStoredSettings(): BrowserVoiceSettings {
  if (typeof window === "undefined") return { ...DEFAULT_SETTINGS };
  try {
    const raw = window.localStorage.getItem(VOICE_SETTINGS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<BrowserVoiceSettings>;
    return {
      voiceURI:
        typeof parsed.voiceURI === "string" && parsed.voiceURI.trim()
          ? parsed.voiceURI.trim()
          : "auto",
      rate:
        typeof parsed.rate === "number" && Number.isFinite(parsed.rate)
          ? Math.min(Math.max(parsed.rate, 0.75), 1.5)
          : 1.0,
      autoRead: Boolean(parsed.autoRead),
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

function writeStoredSettings(settings: BrowserVoiceSettings): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(VOICE_SETTINGS_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage errors
  }
}

class BrowserSpeechEngine {
  private settings: BrowserVoiceSettings = readStoredSettings();
  private playback: BrowserPlaybackState = { ...DEFAULT_PLAYBACK };
  private voices: BrowserVoiceItem[] = [];
  private snapshot: BrowserSpeechSnapshot;
  private listeners = new Set<() => void>();
  private generation = 0;
  private voicesListenerAttached = false;

  constructor() {
    this.voices = this.readAvailableVoices();
    this.snapshot = {
      supported: isSpeechSynthesisSupported(),
      voices: this.voices,
      settings: this.settings,
      playback: this.playback,
    };
    this.ensureVoicesListener();
  }

  private ensureVoicesListener(): void {
    if (this.voicesListenerAttached || !isSpeechSynthesisSupported()) return;
    this.voicesListenerAttached = true;
    const synth = window.speechSynthesis;
    const refresh = () => {
      const next = this.readAvailableVoices();
      this.voices = next;
      this.notify();
    };
    if (typeof synth.addEventListener === "function") {
      synth.addEventListener("voiceschanged", refresh);
    } else {
      synth.onvoiceschanged = refresh;
    }
  }

  private readAvailableVoices(): BrowserVoiceItem[] {
    if (!isSpeechSynthesisSupported()) return [];
    const raw = window.speechSynthesis.getVoices?.() ?? [];
    return filterHumanVoices(raw).map((v) => ({
      voiceURI: v.voiceURI,
      name: v.name,
      lang: v.lang,
    }));
  }

  private notify(): void {
    this.snapshot = {
      supported: isSpeechSynthesisSupported(),
      voices: this.voices,
      settings: this.settings,
      playback: this.playback,
    };
    for (const listener of this.listeners) listener();
  }

  public subscribe = (listener: () => void): (() => void) => {
    this.ensureVoicesListener();
    const freshVoices = this.readAvailableVoices();
    const freshSupported = isSpeechSynthesisSupported();
    const voicesChanged =
      freshVoices.length !== this.voices.length ||
      freshVoices.some(
        (v, idx) =>
          v.voiceURI !== this.voices[idx]?.voiceURI || v.name !== this.voices[idx]?.name,
      );
    if (voicesChanged || freshSupported !== this.snapshot.supported) {
      this.voices = freshVoices;
      this.snapshot = {
        supported: freshSupported,
        voices: this.voices,
        settings: this.settings,
        playback: this.playback,
      };
    }
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  public getSnapshot = (): BrowserSpeechSnapshot => this.snapshot;
  public getSettings = (): BrowserVoiceSettings => this.settings;
  public getPlayback = (): BrowserPlaybackState => this.playback;

  public updateSettings(patch: Partial<BrowserVoiceSettings>): void {
    this.settings = {
      voiceURI:
        typeof patch.voiceURI === "string" && patch.voiceURI.trim()
          ? patch.voiceURI.trim()
          : this.settings.voiceURI,
      rate:
        typeof patch.rate === "number" && Number.isFinite(patch.rate)
          ? Math.min(Math.max(patch.rate, 0.75), 1.5)
          : this.settings.rate,
      autoRead:
        typeof patch.autoRead === "boolean" ? patch.autoRead : this.settings.autoRead,
    };
    writeStoredSettings(this.settings);
    this.notify();
  }

  public stop(): void {
    this.generation += 1;
    if (isSpeechSynthesisSupported()) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore
      }
    }
    if (this.playback.status !== "idle" || this.playback.speakingEntryId !== null) {
      this.playback = { ...DEFAULT_PLAYBACK };
      this.notify();
    }
  }

  public async speak(input: {
    entryId: string;
    agentId: string;
    text: string;
  }): Promise<void> {
    const cleanText = stripMarkdownForSpeech(input.text);
    if (!cleanText) return;

    this.stop();
    const myGen = this.generation;

    if (!isSpeechSynthesisSupported()) {
      this.playback = {
        ...DEFAULT_PLAYBACK,
        error: "Browser text-to-speech is unavailable in this environment.",
      };
      this.notify();
      return;
    }

    const rawVoices = window.speechSynthesis.getVoices?.() ?? [];
    const selectedVoice = selectBestHumanVoice(rawVoices, this.settings.voiceURI);
    const chunks = chunkTextForSpeech(cleanText);

    this.playback = {
      status: "speaking",
      speakingEntryId: input.entryId,
      speakingAgentId: input.agentId,
      error: null,
    };
    this.notify();

    try {
      for (const chunk of chunks) {
        if (myGen !== this.generation) return;
        await this.speakChunk(chunk, selectedVoice, myGen);
      }
    } catch (err) {
      if (myGen === this.generation) {
        this.playback = {
          ...DEFAULT_PLAYBACK,
          error: err instanceof Error ? err.message : "Voice playback failed",
        };
        this.notify();
      }
      return;
    }

    if (myGen === this.generation) {
      this.playback = { ...DEFAULT_PLAYBACK };
      this.notify();
    }
  }

  private speakChunk(
    text: string,
    voice: SpeechSynthesisVoice | null,
    myGen: number,
  ): Promise<void> {
    return new Promise<void>((resolve) => {
      if (myGen !== this.generation) {
        resolve();
        return;
      }
      const utterance = new SpeechSynthesisUtterance(text);
      if (voice) utterance.voice = voice;
      utterance.pitch = 1.0;
      utterance.rate = this.settings.rate;

      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        resolve();
      };

      utterance.onend = done;
      utterance.onerror = done;

      window.speechSynthesis.speak(utterance);
    });
  }

  public resetForTests(): void {
    this.stop();
    this.settings = { ...DEFAULT_SETTINGS };
    this.playback = { ...DEFAULT_PLAYBACK };
    this.voices = this.readAvailableVoices();
    this.notify();
  }
}

export const browserSpeechEngine = new BrowserSpeechEngine();

export function useBrowserSpeech(): BrowserSpeechSnapshot {
  return useSyncExternalStore(
    browserSpeechEngine.subscribe,
    browserSpeechEngine.getSnapshot,
    browserSpeechEngine.getSnapshot,
  );
}

export function clearBrowserSpeechForTests(): void {
  browserSpeechEngine.resetForTests();
}
