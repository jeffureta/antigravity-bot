#!/usr/bin/env node
import readline from "node:readline";

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
let nextReqId = 9000;
const pendingReplies = new Map();

function send(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let msg;
  try {
    msg = JSON.parse(trimmed);
  } catch {
    return;
  }

  if (msg.id !== undefined && !msg.method) {
    const resolver = pendingReplies.get(msg.id);
    if (resolver) {
      pendingReplies.delete(msg.id);
      resolver(msg.result);
    }
    return;
  }

  const { id, method, params } = msg;

  if (method === "initialize") {
    send({
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: 1,
        agentCapabilities: {
          loadSession: true,
          sessionCapabilities: { resume: {}, load: {}, close: {} },
          _meta: { antigravity: { systemPrompt: { append: true } } },
        },
      },
    });
    return;
  }

  if (method === "session/new") {
    send({
      jsonrpc: "2.0",
      id,
      result: {
        sessionId: `sess-${Date.now()}`,
        modes: {
          availableModes: [
            { id: "default", name: "Default" },
            { id: "auto_edit", name: "Auto Edit" },
            { id: "yolo", name: "YOLO" },
          ],
          currentModeId: "default",
        },
        models: { currentModelId: "gemini-3.8-flash-medium" },
      },
    });
    return;
  }

  if (method === "session/resume" || method === "session/load") {
    send({
      jsonrpc: "2.0",
      id,
      result: {
        sessionId: params.sessionId,
        modes: {
          availableModes: [{ id: "default" }, { id: "auto_edit" }, { id: "yolo" }],
          currentModeId: "default",
        },
      },
    });
    return;
  }

  if (method === "session/set_model" || method === "session/set_mode" || method === "session/close") {
    send({ jsonrpc: "2.0", id, result: {} });
    return;
  }

  if (method === "session/prompt") {
    const text = params?.prompt?.[0]?.text ?? "";
    const sid = params.sessionId;

    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: sid,
        update: {
          sessionUpdate: "agent_thought_chunk",
          content: { type: "text", text: "Planning response..." },
        },
      },
    });

    if (text.includes("NEED_APPROVAL")) {
      const reqId = nextReqId++;
      pendingReplies.set(reqId, (res) => {
        const outcome = res?.outcome?.outcome ?? "cancelled";
        send({
          jsonrpc: "2.0",
          method: "session/update",
          params: {
            sessionId: sid,
            update: {
              sessionUpdate: "tool_call",
              toolCallId: "tc-1",
              title: "Run ls -la",
              kind: "terminal",
              status: outcome === "selected" ? "completed" : "denied",
            },
          },
        });
        send({
          jsonrpc: "2.0",
          method: "session/update",
          params: {
            sessionId: sid,
            update: {
              sessionUpdate: "agent_message_chunk",
              content: { type: "text", text: `&_a_m_p_;_Result: ${outcome}` },
            },
          },
        });
        send({ jsonrpc: "2.0", id, result: { stopReason: "end_turn" } });
      });

      send({
        jsonrpc: "2.0",
        id: reqId,
        method: "session/request_permission",
        params: {
          sessionId: sid,
          toolCall: { title: "Run shell command: ls -la", rawInput: { cmd: "ls -la" } },
          options: [
            { optionId: "allow_once", name: "Allow once", kind: "allow_once" },
            { optionId: "allow_always", name: "Allow always", kind: "allow_always" },
          ],
        },
      });
      return;
    }

    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: sid,
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: `&_a_m_p_;_Echo: ${text}` },
        },
      },
    });
    send({ jsonrpc: "2.0", id, result: { stopReason: "end_turn" } });
  }
});
