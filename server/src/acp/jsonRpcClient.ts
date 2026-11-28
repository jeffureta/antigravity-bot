import { EventEmitter } from "node:events";
import type { ChildProcessWithoutNullStreams } from "node:child_process";

export interface JsonRpcErrorShape {
  code: number;
  message: string;
  data?: unknown;
}

export class JsonRpcError extends Error {
  public readonly code: number;
  public readonly data?: unknown;

  constructor(err: JsonRpcErrorShape) {
    super(err.message || `JSON-RPC error ${err.code}`);
    this.name = "JsonRpcError";
    this.code = err.code;
    this.data = err.data;
  }
}

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer?: NodeJS.Timeout;
}

export class JsonRpcStdioClient extends EventEmitter {
  private readonly proc: ChildProcessWithoutNullStreams;
  private nextId = 1;
  private buffer = "";
  private closed = false;
  private readonly pending = new Map<number | string, PendingRequest>();
  private readonly stderrLines: string[] = [];

  constructor(proc: ChildProcessWithoutNullStreams) {
    super();
    this.proc = proc;

    proc.stdout.setEncoding("utf-8");
    proc.stdout.on("data", (chunk: string) => this.onData(chunk));

    proc.stderr.setEncoding("utf-8");
    proc.stderr.on("data", (chunk: string) => {
      for (const line of chunk.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        this.stderrLines.push(trimmed);
        if (this.stderrLines.length > 80) this.stderrLines.shift();
      }
    });

    proc.once("exit", (code, signal) => {
      this.closed = true;
      const err = new Error(
        `ACP process exited (code=${code ?? "null"}, signal=${signal ?? "null"})`,
      );
      this.rejectAll(err);
      this.emit("exit", { code, signal });
    });

    proc.once("error", (err) => {
      this.closed = true;
      this.rejectAll(err);
      this.emit("error", err);
    });
  }

  public getStderrTail(): string {
    return this.stderrLines.slice(-20).join("\n");
  }

  public isClosed(): boolean {
    return this.closed || this.proc.killed;
  }

  public request<T = Record<string, unknown>>(
    method: string,
    params?: Record<string, unknown>,
    timeoutMs: number = 60_000,
  ): Promise<T> {
    if (this.isClosed()) {
      return Promise.reject(new Error(`Cannot send ${method}: ACP process is closed`));
    }

    const id = this.nextId++;
    const payload = JSON.stringify({
      jsonrpc: "2.0",
      id,
      method,
      ...(params !== undefined ? { params } : {}),
    });

    return new Promise<T>((resolve, reject) => {
      const entry: PendingRequest = {
        resolve: resolve as (v: unknown) => void,
        reject,
      };
      if (timeoutMs > 0) {
        entry.timer = setTimeout(() => {
          this.pending.delete(id);
          reject(new Error(`JSON-RPC request "${method}" timed out after ${timeoutMs}ms`));
        }, timeoutMs);
      }
      this.pending.set(id, entry);

      try {
        this.proc.stdin.write(`${payload}\n`);
      } catch (err) {
        if (entry.timer) clearTimeout(entry.timer);
        this.pending.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  public notify(method: string, params?: Record<string, unknown>): void {
    if (this.isClosed()) return;
    const payload = JSON.stringify({
      jsonrpc: "2.0",
      method,
      ...(params !== undefined ? { params } : {}),
    });
    try {
      this.proc.stdin.write(`${payload}\n`);
    } catch {
      // Ignore write errors on closing stream
    }
  }

  public respond(id: number | string, result: unknown): void {
    if (this.isClosed()) return;
    const payload = JSON.stringify({
      jsonrpc: "2.0",
      id,
      result,
    });
    try {
      this.proc.stdin.write(`${payload}\n`);
    } catch {
      // Ignore write errors on closing stream
    }
  }

  public respondError(id: number | string, code: number, message: string): void {
    if (this.isClosed()) return;
    const payload = JSON.stringify({
      jsonrpc: "2.0",
      id,
      error: { code, message },
    });
    try {
      this.proc.stdin.write(`${payload}\n`);
    } catch {
      // Ignore
    }
  }

  private onData(chunk: string): void {
    this.buffer += chunk;
    let nlIndex: number;
    while ((nlIndex = this.buffer.indexOf("\n")) !== -1) {
      const line = this.buffer.slice(0, nlIndex).trim();
      this.buffer = this.buffer.slice(nlIndex + 1);
      if (!line) continue;
      this.handleLine(line);
    }
  }

  private handleLine(line: string): void {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(line) as Record<string, unknown>;
    } catch {
      return;
    }

    const hasId = msg.id !== undefined && msg.id !== null;
    const hasMethod = typeof msg.method === "string";

    // Server -> Client request
    if (hasId && hasMethod) {
      this.emit("request", {
        id: msg.id as number | string,
        method: msg.method as string,
        params: (msg.params ?? {}) as Record<string, unknown>,
      });
      return;
    }

    // Server -> Client notification
    if (!hasId && hasMethod) {
      this.emit("notification", {
        method: msg.method as string,
        params: (msg.params ?? {}) as Record<string, unknown>,
      });
      return;
    }

    // Response to Client -> Server request
    if (hasId && !hasMethod) {
      const pending = this.pending.get(msg.id as number | string);
      if (!pending) return;
      this.pending.delete(msg.id as number | string);
      if (pending.timer) clearTimeout(pending.timer);

      if (msg.error && typeof msg.error === "object") {
        pending.reject(new JsonRpcError(msg.error as JsonRpcErrorShape));
      } else {
        pending.resolve(msg.result);
      }
    }
  }

  private rejectAll(err: Error): void {
    for (const [id, pending] of this.pending.entries()) {
      this.pending.delete(id);
      if (pending.timer) clearTimeout(pending.timer);
      pending.reject(err);
    }
  }
}
