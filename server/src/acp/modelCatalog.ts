import { execFile } from "node:child_process";
import type { ModelOption } from "../../../shared/types.js";
import { resolveAgyBinary } from "../config.js";

const CACHE_TTL_MS = 10 * 60 * 1000;

export function parseAgyModelsOutput(raw: string): ModelOption[] {
  const models: ModelOption[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("Fetching ")) continue;
    const parts = trimmed.split("\t");
    if (parts.length >= 2) {
      const id = parts[0].trim();
      const label = parts.slice(1).join(" ").trim();
      if (id && label) {
        models.push({ id, label });
      }
    }
  }
  return models;
}

export class ModelCatalogService {
  private cache: { models: ModelOption[]; fetchedAt: number } | null = null;
  private versionCache: string | null = null;
  private readonly agyBin: string;

  constructor(agyBin: string = resolveAgyBinary()) {
    this.agyBin = agyBin;
  }

  public async getVersion(): Promise<string | null> {
    if (this.versionCache) return this.versionCache;
    return new Promise((resolve) => {
      execFile(this.agyBin, ["--version"], { timeout: 5000 }, (err, stdout) => {
        if (err) {
          resolve(null);
          return;
        }
        const ver = stdout.trim().split(/\r?\n/).pop()?.trim() ?? null;
        this.versionCache = ver;
        resolve(ver);
      });
    });
  }

  public async listModels(forceRefresh: boolean = false): Promise<ModelOption[]> {
    if (!forceRefresh && this.cache && Date.now() - this.cache.fetchedAt < CACHE_TTL_MS) {
      return this.cache.models;
    }

    return new Promise((resolve) => {
      execFile(this.agyBin, ["models"], { timeout: 15_000 }, (err, stdout) => {
        if (err) {
          resolve(this.cache?.models ?? []);
          return;
        }
        const parsed = parseAgyModelsOutput(stdout);
        if (parsed.length > 0) {
          this.cache = { models: parsed, fetchedAt: Date.now() };
        }
        resolve(parsed.length > 0 ? parsed : (this.cache?.models ?? []));
      });
    });
  }
}
