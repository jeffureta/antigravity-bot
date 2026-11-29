import { execSync } from "node:child_process";
import os from "node:os";
import { MIN_MEMORY_HEADROOM_MB } from "../config.js";

export interface MemoryCheckResult {
  ok: boolean;
  headroomMb: number | null;
  minHeadroomMb: number;
}

export function parseVmStatOutput(output: string): number | null {
  const pageMatch = output.match(/page size of (\d+) bytes/i);
  const pageSize = pageMatch ? parseInt(pageMatch[1], 10) : 16384;

  const readPages = (label: string): number => {
    const re = new RegExp(`^${label}:\\s+(\\d+)\\.?`, "mi");
    const match = output.match(re);
    return match ? parseInt(match[1], 10) : 0;
  };

  const free = readPages("Pages free");
  const inactive = readPages("Pages inactive");
  const speculative = readPages("Pages speculative");
  const purgeable = readPages("Pages purgeable");

  const totalPages = free + inactive + speculative + purgeable;
  if (totalPages <= 0) return null;

  return Math.round((totalPages * pageSize) / (1024 * 1024));
}

export class MemoryGovernor {
  private readonly minHeadroomMb: number;
  private readonly vmStatRunner: () => string;

  constructor(
    minHeadroomMb: number = MIN_MEMORY_HEADROOM_MB,
    vmStatRunner: () => string = () =>
      execSync("vm_stat", { encoding: "utf-8", timeout: 1000 }),
  ) {
    this.minHeadroomMb = minHeadroomMb;
    this.vmStatRunner = vmStatRunner;
  }

  public getAvailableHeadroomMb(): number | null {
    if (this.vmStatRunner) {
      try {
        const parsed = parseVmStatOutput(this.vmStatRunner());
        if (parsed !== null) return parsed;
      } catch {
        // Fallback below
      }
    }
    try {
      if (process.platform === "darwin") {
        const parsed = parseVmStatOutput(this.vmStatRunner());
        if (parsed !== null) return parsed;
      }
    } catch {
      // Fallback below
    }
    return Math.round(os.freemem() / (1024 * 1024));
  }

  public checkHeadroom(): MemoryCheckResult {
    const headroomMb = this.getAvailableHeadroomMb();
    if (headroomMb === null) {
      return { ok: true, headroomMb: null, minHeadroomMb: this.minHeadroomMb };
    }
    return {
      ok: headroomMb >= this.minHeadroomMb,
      headroomMb,
      minHeadroomMb: this.minHeadroomMb,
    };
  }
}
