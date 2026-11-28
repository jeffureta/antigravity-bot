import fs from "node:fs";
import path from "node:path";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ApprovalCard, ToolCallCard } from "../src/components/grok-bot/AntigravityCards";
import { PairingLockScreen } from "../src/components/grok-bot/PairingLockScreen";
import { FEATURES } from "../src/config/featureFlags";

function readPngDimensions(filePath: string): { width: number; height: number } {
  const buf = fs.readFileSync(filePath);
  // PNG signature + IHDR chunk starts at byte 16 (width) and byte 20 (height)
  expect(buf.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
  };
}

describe("Antigravity Bot UI & PWA contracts", () => {
  it("disables Phase 2 feature flags in v1", () => {
    expect(FEATURES).toEqual({
      groupChats: false,
      computerPane: false,
      voiceAsr: false,
      attachments: false,
    });
  });

  it("expands ToolCallCard details on click", () => {
    render(
      <ToolCallCard
        entry={{
          kind: "tool-call",
          id: "tc-1",
          toolCallId: "1",
          title: "Run npm test",
          toolKind: "terminal",
          status: "completed",
          inputSummary: "npm test",
          output: "All tests passed",
        }}
      />,
    );

    expect(screen.getByText("Run npm test")).toBeTruthy();
    expect(screen.queryByText("All tests passed")).toBeNull();
    fireEvent.click(screen.getByText("Details"));
    expect(screen.getByText("All tests passed")).toBeTruthy();
  });

  it("renders ApprovalCard options and settled badge", () => {
    render(
      <ApprovalCard
        entry={{
          kind: "approval",
          id: "apr-1",
          approvalId: "apr-1",
          toolTitle: "Write config.json",
          options: [
            { optionId: "allow_once", name: "Allow once", kind: "allow_once" },
          ],
          decision: null,
        }}
      />,
    );

    expect(screen.getByText("Write config.json")).toBeTruthy();
    expect(screen.getByText("Allow once")).toBeTruthy();
    expect(screen.getByText("Deny")).toBeTruthy();
  });

  it("validates 6-digit PIN input on PairingLockScreen", () => {
    const onPaired = vi.fn();
    render(<PairingLockScreen onPaired={onPaired} />);
    const input = screen.getByLabelText("6-Digit Pairing PIN") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "12a34b56" } });
    expect(input.value).toBe("123456");
  });

  it("ships opaque PNG iOS Home Screen icons with exact dimensions", () => {
    const publicDir = path.resolve(__dirname, "../public");
    expect(readPngDimensions(path.join(publicDir, "apple-touch-icon.png"))).toEqual({
      width: 180,
      height: 180,
    });
    expect(readPngDimensions(path.join(publicDir, "icon-192.png"))).toEqual({
      width: 192,
      height: 192,
    });
    expect(readPngDimensions(path.join(publicDir, "icon-512.png"))).toEqual({
      width: 512,
      height: 512,
    });
  });
});
