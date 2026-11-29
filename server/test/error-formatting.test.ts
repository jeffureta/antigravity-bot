import { describe, expect, it } from "vitest";
import { classifyTurnError, formatDebugToken } from "../../shared/errorFormatting.js";

describe("Structured error formatting and AI debug tokens", () => {
  it("classifies ACP Session not found errors with human copy and compact AI debug token", () => {
    const structured = classifyTurnError({
      message: "Session not found: c5836729-2f35-441f-81c3-7a797d9d9ddc",
      botId: "assistant",
      sessionId: "c5836729-2f35-441f-81c3-7a797d9d9ddc",
      phase: "session/prompt",
      rpcMethod: "session/prompt",
      rpcCode: -32603,
      stderrTail: "session missing in acp runtime",
    });

    expect(structured.code).toBe("E_ACP_SESSION_NOT_FOUND");
    expect(structured.title).toMatch(/session/i);
    expect(structured.summary).not.toContain("-32603");
    expect(structured.recoveryAction).toBe("reset-session");
    expect(structured.diagnostics.fileHint).toBe("server/src/acp/agyProcess.ts");
    expect(structured.debugToken).toContain("AGY_ERR_V1");
    expect(structured.debugToken).toContain("code=E_ACP_SESSION_NOT_FOUND");
    expect(structured.debugToken).toContain("bot=assistant");
    expect(structured.debugToken).toContain("c5836729-2f35-441f-81c3-7a797d9d9ddc");

    const lines = structured.debugToken.split("\n");
    expect(lines).toHaveLength(2);
    const parsed = JSON.parse(lines[1]);
    expect(parsed.v).toBe(1);
    expect(parsed.code).toBe("E_ACP_SESSION_NOT_FOUND");
    expect(parsed.rpcCode).toBe(-32603);
  });

  it("classifies auth, memory headroom, timeout, process exit, and network/restart errors", () => {
    const auth = classifyTurnError({
      message: "Authentication required: please sign in",
      botId: "builder",
      rpcCode: -32000,
    });
    expect(auth.code).toBe("E_ACP_AUTH_REQUIRED");
    expect(auth.authRequired).toBe(true);
    expect(auth.recoveryAction).toBe("login");

    const mem = classifyTurnError({
      message: "Insufficient Mac RAM headroom (256 MB < 512 MB)",
      botId: "assistant",
      code: "E_LOW_MEMORY_HEADROOM",
    });
    expect(mem.code).toBe("E_LOW_MEMORY_HEADROOM");
    expect(mem.recoveryAction).toBe("retry");
    expect(mem.diagnostics.fileHint).toBe("server/src/capacity/memoryGovernor.ts");

    const timeout = classifyTurnError({
      message: 'JSON-RPC request "session/new" timed out after 60000ms',
      botId: "assistant",
      rpcMethod: "session/new",
    });
    expect(timeout.code).toBe("E_ACP_TIMEOUT");
    expect(timeout.recoveryAction).toBe("retry");

    const exited = classifyTurnError({
      message: "ACP process exited (code=1, signal=null)",
      botId: "assistant",
    });
    expect(exited.code).toBe("E_ACP_PROCESS_EXITED");

    const network = classifyTurnError({
      message: "TypeError: Failed to fetch",
      botId: "assistant",
      phase: "http/turns",
    });
    expect(network.code).toBe("E_NETWORK_UNREACHABLE");
    expect(network.recoveryAction).toBe("retry");

    const restarting = classifyTurnError({
      message: "Bad Gateway",
      botId: "assistant",
      httpStatus: 502,
      phase: "http/turns",
    });
    expect(restarting.code).toBe("E_SERVER_RESTARTING");
  });

  it("formatDebugToken truncates oversized raw messages and stderr tails cleanly", () => {
    const token = formatDebugToken({
      v: 1,
      code: "E_INTERNAL",
      phase: "unknown",
      botId: "assistant",
      sessionId: null,
      rpcMethod: null,
      rpcCode: null,
      httpStatus: null,
      rawMessage: "x".repeat(800),
      stderrTail: "y".repeat(800),
      fileHint: null,
      ts: "2026-11-29T00:00:00.000Z",
    });
    expect(token.length).toBeLessThan(1200);
  });
});
