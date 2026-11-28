import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type {
  RobotVoicePreset,
  TtsRequestPayload,
  TtsVoiceOption,
} from "../../../shared/types.js";

const execFileAsync = promisify(execFile);

export const MAX_TTS_TEXT_LENGTH = 2500;
export const MIN_TTS_RATE = 110;
export const MAX_TTS_RATE = 300;
export const DEFAULT_TTS_RATE = 185;

export const ROBOT_VOICE_PRESETS: readonly TtsVoiceOption[] = [
  {
    id: "zarvox",
    label: "Zarvox (Classic Robot)",
    description: "Iconic robotic metallic speech",
    macVoice: "Zarvox",
  },
  {
    id: "trinoids",
    label: "Trinoids (Sci-Fi Droid)",
    description: "Multi-harmonic synthetic droid voice",
    macVoice: "Trinoids",
  },
  {
    id: "fred",
    label: "Fred (1984 Retro)",
    description: "Vintage Macintosh computer voice",
    macVoice: "Fred",
  },
  {
    id: "cyber-dsp",
    label: "Cyber DSP (Ring-Mod)",
    description: "Vocoder & ring-modulated cybernetic voice",
    macVoice: "Fred",
  },
];

const PRESET_MAP = new Map<RobotVoicePreset, TtsVoiceOption>(
  ROBOT_VOICE_PRESETS.map((preset) => [preset.id, preset]),
);

let synthesisQueue: Promise<unknown> = Promise.resolve();

/**
 * Strips markdown formatting, fenced code blocks, and raw URLs into
 * clean natural text suitable for spoken TTS output.
 */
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

export type SayRunner = (args: string[], outPath: string) => Promise<void>;

async function defaultSayRunner(args: string[]): Promise<void> {
  await execFileAsync("/usr/bin/say", args, { timeout: 25_000 });
}

export function isMacSayAvailable(): boolean {
  return process.platform === "darwin" && fs.existsSync("/usr/bin/say");
}

export async function synthesizeSpeech(
  payload: TtsRequestPayload,
  options?: { runSay?: SayRunner },
): Promise<{ audio: Buffer; contentType: string; voice: RobotVoicePreset }> {
  const voiceId: RobotVoicePreset = payload.voice ?? "zarvox";
  const preset = PRESET_MAP.get(voiceId);
  if (!preset) {
    throw new Error(`Unsupported voice preset: ${String(payload.voice)}`);
  }

  const cleaned = stripMarkdownForSpeech(payload.text ?? "");
  if (!cleaned) {
    throw new Error("No speakable text provided");
  }

  const clampedText = cleaned.slice(0, MAX_TTS_TEXT_LENGTH);
  const rawRate = Number.isFinite(payload.rate)
    ? Number(payload.rate)
    : DEFAULT_TTS_RATE;
  const clampedRate = Math.round(
    Math.min(Math.max(rawRate, MIN_TTS_RATE), MAX_TTS_RATE),
  );

  const run = async () => {
    const id = crypto.randomUUID();
    const m4aPath = path.join(os.tmpdir(), `agybot-tts-${id}.m4a`);
    const wavPath = path.join(os.tmpdir(), `agybot-tts-${id}.wav`);
    const runSay: SayRunner =
      options?.runSay ?? ((args) => defaultSayRunner(args));

    try {
      try {
        await runSay(
          [
            "-v",
            preset.macVoice,
            "-r",
            String(clampedRate),
            "--file-format=m4af",
            "--data-format=aac",
            "-o",
            m4aPath,
            clampedText,
          ],
          m4aPath,
        );
        const audio = fs.readFileSync(m4aPath);
        if (audio.length > 0) {
          return { audio, contentType: "audio/mp4", voice: voiceId };
        }
      } catch {
        // Fallback to uncompressed WAV if AAC encoding fails on host
      }

      await runSay(
        [
          "-v",
          preset.macVoice,
          "-r",
          String(clampedRate),
          "--file-format=WAVE",
          "--data-format=LEI16@22050",
          "-o",
          wavPath,
          clampedText,
        ],
        wavPath,
      );
      const wavAudio = fs.readFileSync(wavPath);
      return { audio: wavAudio, contentType: "audio/wav", voice: voiceId };
    } finally {
      for (const filePath of [m4aPath, wavPath]) {
        try {
          if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
        } catch {
          // Ignore temp file cleanup errors
        }
      }
    }
  };

  const task = synthesisQueue.then(run, run);
  synthesisQueue = task.catch(() => undefined);
  return task;
}
