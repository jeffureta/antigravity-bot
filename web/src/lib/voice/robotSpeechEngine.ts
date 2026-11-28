import { useSyncExternalStore } from "react";
import type { RobotVoicePreset } from "../../../../shared/types";

export const VOICE_SETTINGS_STORAGE_KEY = "agybot-voice-settings-v1";

export interface RobotVoiceSettings {
  preset: RobotVoicePreset;
  rate: number; // 0.75 - 1.5 multiplier
  autoRead: boolean;
}

export interface RobotPlaybackState {
  status: "idle" | "loading" | "speaking";
  speakingEntryId: string | null;
  speakingAgentId: string | null;
  error: string | null;
}

export interface RobotSpeechSnapshot {
  settings: RobotVoiceSettings;
  playback: RobotPlaybackState;
}

export const ROBOT_VOICE_OPTIONS: ReadonlyArray<{
  id: RobotVoicePreset;
  label: string;
  description: string;
}> = [
  {
    id: "zarvox",
    label: "Zarvox (Classic Robot)",
    description: "Iconic robotic metallic speech",
  },
  {
    id: "trinoids",
    label: "Trinoids (Sci-Fi Droid)",
    description: "Multi-harmonic synthetic droid voice",
  },
  {
    id: "fred",
    label: "Fred (1984 Retro)",
    description: "Vintage Macintosh computer voice",
  },
  {
    id: "cyber-dsp",
    label: "Cyber DSP (Ring-Mod)",
    description: "Web Audio ring-modulator robot filter",
  },
];

const DEFAULT_SETTINGS: RobotVoiceSettings = {
  preset: "zarvox",
  rate: 1.0,
  autoRead: false,
};

const DEFAULT_PLAYBACK: RobotPlaybackState = {
  status: "idle",
  speakingEntryId: null,
  speakingAgentId: null,
  error: null,
};

function isValidPreset(value: unknown): value is RobotVoicePreset {
  return (
    value === "zarvox" ||
    value === "trinoids" ||
    value === "fred" ||
    value === "cyber-dsp"
  );
}

function readStoredSettings(): RobotVoiceSettings {
  if (typeof window === "undefined") return { ...DEFAULT_SETTINGS };
  try {
    const raw = window.localStorage.getItem(VOICE_SETTINGS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<RobotVoiceSettings>;
    return {
      preset: isValidPreset(parsed.preset) ? parsed.preset : "zarvox",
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

function writeStoredSettings(settings: RobotVoiceSettings): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(
      VOICE_SETTINGS_STORAGE_KEY,
      JSON.stringify(settings),
    );
  } catch {
    // Ignore storage errors
  }
}

function stripMarkdownClient(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?```/g, " Code block omitted. ")
    .replace(/`([^`\n]+)`/g, "$1")
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, "$1")
    .replace(/https?:\/\/\S+/g, "")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/(\*\*|__|~~|\*|_)/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

class RobotSpeechEngine {
  private settings: RobotVoiceSettings = readStoredSettings();
  private playback: RobotPlaybackState = { ...DEFAULT_PLAYBACK };
  private snapshot: RobotSpeechSnapshot = {
    settings: this.settings,
    playback: this.playback,
  };
  private listeners = new Set<() => void>();
  private generation = 0;
  private abortController: AbortController | null = null;
  private activeSource: AudioBufferSourceNode | null = null;
  private activeOscillator: OscillatorNode | null = null;
  private audioCtx: AudioContext | null = null;

  private notify(): void {
    this.snapshot = {
      settings: this.settings,
      playback: this.playback,
    };
    for (const listener of this.listeners) listener();
  }

  public subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  public getSnapshot = (): RobotSpeechSnapshot => this.snapshot;
  public getSettings = (): RobotVoiceSettings => this.settings;
  public getPlayback = (): RobotPlaybackState => this.playback;

  public updateSettings(patch: Partial<RobotVoiceSettings>): void {
    this.settings = {
      preset: isValidPreset(patch.preset) ? patch.preset : this.settings.preset,
      rate:
        typeof patch.rate === "number" && Number.isFinite(patch.rate)
          ? Math.min(Math.max(patch.rate, 0.75), 1.5)
          : this.settings.rate,
      autoRead:
        typeof patch.autoRead === "boolean"
          ? patch.autoRead
          : this.settings.autoRead,
    };
    writeStoredSettings(this.settings);
    this.notify();
  }

  public stop(): void {
    this.generation += 1;
    this.abortController?.abort();
    this.abortController = null;

    if (this.activeSource) {
      try {
        this.activeSource.stop();
        this.activeSource.disconnect();
      } catch {
        // Ignore already stopped audio node
      }
      this.activeSource = null;
    }

    if (this.activeOscillator) {
      try {
        this.activeOscillator.stop();
        this.activeOscillator.disconnect();
      } catch {
        // Ignore
      }
      this.activeOscillator = null;
    }

    if (typeof window !== "undefined" && "speechSynthesis" in window) {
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

  private getAudioContext(): AudioContext | null {
    if (typeof window === "undefined") return null;
    const Ctor =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (!Ctor) return null;
    if (!this.audioCtx) {
      this.audioCtx = new Ctor();
    }
    if (this.audioCtx.state === "suspended") {
      void this.audioCtx.resume().catch(() => undefined);
    }
    return this.audioCtx;
  }

  public async speak(input: {
    entryId: string;
    agentId: string;
    text: string;
  }): Promise<void> {
    const cleanText = stripMarkdownClient(input.text);
    if (!cleanText) return;

    this.stop();
    const myGen = this.generation;
    const controller = new AbortController();
    this.abortController = controller;

    this.playback = {
      status: "loading",
      speakingEntryId: input.entryId,
      speakingAgentId: input.agentId,
      error: null,
    };
    this.notify();

    try {
      const wpm = Math.round(185 * this.settings.rate);
      const res = await fetch("/api/tts", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text: cleanText,
          voice: this.settings.preset,
          rate: wpm,
        }),
        signal: controller.signal,
      });

      if (myGen !== this.generation) return;
      if (!res.ok) throw new Error(`TTS HTTP ${res.status}`);

      const arrayBuf = await res.arrayBuffer();
      if (myGen !== this.generation) return;

      const ctx = this.getAudioContext();
      if (!ctx) throw new Error("AudioContext unavailable");

      const decoded = await ctx.decodeAudioData(arrayBuf.slice(0));
      if (myGen !== this.generation) return;

      await this.playAudioBuffer(ctx, decoded, myGen);
    } catch (err) {
      if (myGen !== this.generation || controller.signal.aborted) return;
      // Seamless Web Speech API fallback (for offline PWA or non-macOS)
      await this.speakWithWebSpeech(cleanText, myGen).catch(() => {
        if (myGen === this.generation) {
          this.playback = {
            ...DEFAULT_PLAYBACK,
            error: err instanceof Error ? err.message : "Voice playback failed",
          };
          this.notify();
        }
      });
    }
  }

  private playAudioBuffer(
    ctx: AudioContext,
    buffer: AudioBuffer,
    myGen: number,
  ): Promise<void> {
    return new Promise<void>((resolve) => {
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      this.activeSource = source;

      if (this.settings.preset === "cyber-dsp") {
        const filter = ctx.createBiquadFilter();
        filter.type = "bandpass";
        filter.frequency.value = 1450;
        filter.Q.value = 1.4;

        const ringGain = ctx.createGain();
        ringGain.gain.value = 0.5;

        const osc = ctx.createOscillator();
        osc.type = "sawtooth";
        osc.frequency.value = 58;
        const oscDepth = ctx.createGain();
        oscDepth.gain.value = 0.48;
        osc.connect(oscDepth);
        oscDepth.connect(ringGain.gain);
        osc.start();
        this.activeOscillator = osc;

        source.connect(filter);
        filter.connect(ringGain);
        ringGain.connect(ctx.destination);
      } else {
        source.connect(ctx.destination);
      }

      this.playback = {
        ...this.playback,
        status: "speaking",
      };
      this.notify();

      source.onended = () => {
        if (this.activeOscillator) {
          try {
            this.activeOscillator.stop();
            this.activeOscillator.disconnect();
          } catch {
            // Ignore
          }
          this.activeOscillator = null;
        }
        this.activeSource = null;
        if (myGen === this.generation) {
          this.playback = { ...DEFAULT_PLAYBACK };
          this.notify();
        }
        resolve();
      };

      source.start(0);
    });
  }

  private speakWithWebSpeech(text: string, myGen: number): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      if (
        typeof window === "undefined" ||
        !("speechSynthesis" in window) ||
        typeof SpeechSynthesisUtterance === "undefined"
      ) {
        reject(new Error("Web Speech unavailable"));
        return;
      }

      const utterance = new SpeechSynthesisUtterance(text);
      const voices = window.speechSynthesis.getVoices?.() ?? [];
      const robotMatch = voices.find((v) =>
        /zarvox|trinoids|fred|albert|robot/i.test(v.name),
      );
      if (robotMatch) {
        utterance.voice = robotMatch;
      } else {
        utterance.pitch = 0.65;
      }
      utterance.rate = this.settings.rate;

      this.playback = {
        ...this.playback,
        status: "speaking",
      };
      this.notify();

      utterance.onend = () => {
        if (myGen === this.generation) {
          this.playback = { ...DEFAULT_PLAYBACK };
          this.notify();
        }
        resolve();
      };
      utterance.onerror = () => {
        if (myGen === this.generation) {
          this.playback = { ...DEFAULT_PLAYBACK };
          this.notify();
        }
        resolve();
      };

      window.speechSynthesis.speak(utterance);
    });
  }

  public resetForTests(): void {
    this.stop();
    this.settings = { ...DEFAULT_SETTINGS };
    this.playback = { ...DEFAULT_PLAYBACK };
    this.notify();
  }
}

export const robotSpeechEngine = new RobotSpeechEngine();

export function useRobotSpeech(): RobotSpeechSnapshot {
  return useSyncExternalStore(
    robotSpeechEngine.subscribe,
    robotSpeechEngine.getSnapshot,
    robotSpeechEngine.getSnapshot,
  );
}

export function clearRobotSpeechForTests(): void {
  robotSpeechEngine.resetForTests();
}
