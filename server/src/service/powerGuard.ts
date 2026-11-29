import { spawn, type ChildProcess } from "node:child_process";

export interface PowerAssertionOptions {
  enabled?: boolean;
  platform?: string;
  targetPid?: number;
  spawnFn?: (command: string, args: string[]) => ChildProcess;
}

export class PowerAssertionGuard {
  private child: ChildProcess | null = null;
  private active = false;

  constructor(options: PowerAssertionOptions = {}) {
    const enabled = options.enabled ?? true;
    const platform = options.platform ?? process.platform;
    const targetPid = options.targetPid ?? process.pid;
    const spawnFn = options.spawnFn ?? ((cmd, args) => spawn(cmd, args, { stdio: "ignore" }));

    if (enabled && platform === "darwin") {
      try {
        const proc = spawnFn("/usr/bin/caffeinate", ["-s", "-w", String(targetPid)]);
        if (proc && typeof proc.on === "function") {
          proc.on("error", () => {
            this.active = false;
            this.child = null;
          });
          proc.on("exit", () => {
            this.active = false;
            this.child = null;
          });
        }
        if (proc && typeof proc.unref === "function") {
          proc.unref();
        }
        this.child = proc;
        this.active = true;
      } catch {
        this.active = false;
        this.child = null;
      }
    }
  }

  public isActive(): boolean {
    return this.active;
  }

  public release(): void {
    if (this.child) {
      try {
        this.child.kill();
      } catch {
        // Ignore
      }
      this.child = null;
    }
    this.active = false;
  }
}
