import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ConnectPhoneModal } from "../src/components/grok-bot/ConnectPhoneModal";
import { antigravityApi } from "../src/lib/api/antigravityClient";

describe("ConnectPhoneModal Siri & Push Hub", () => {
  it("renders PWA tab by default and switches to Siri & Push tab with shortcut links", async () => {
    vi.spyOn(antigravityApi, "getPairingInfo").mockResolvedValue({
      pin: "123456",
      bootstrapToken: "boot123",
      endpoints: {
        port: 4180,
        lanIp: "192.168.1.50",
        selectedInterface: "en0",
        localHostName: "mac",
        mDnsUrl: "http://mac.local:4180",
        ipUrl: "http://192.168.1.50:4180",
        tailscaleUrl: null,
        publicUrl: "https://bot.example.com",
        pairingUrl: "http://192.168.1.50:4180/?pair=boot123",
      },
    });

    vi.spyOn(antigravityApi, "getHealth").mockResolvedValue({
      ok: true,
      pid: 100,
      uptimeSec: 3600,
      rssMb: 42,
      agyVersion: "1.0.0",
      activeWorkers: 0,
      maxConcurrentWorkers: 2,
      workerIdleTimeoutMs: 180000,
      memoryHeadroomMb: 1024,
      minMemoryHeadroomMb: 512,
      keepAwakeActive: true,
    });

    vi.spyOn(antigravityApi, "getSiriSetup").mockResolvedValue({
      siriToken: "abcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890",
      publicUrl: "https://bot.example.com",
      preferredBaseUrl: "https://bot.example.com",
      endpoints: {
        askUrl: "https://bot.example.com/api/siri/ask",
        statusUrl: "https://bot.example.com/api/siri/status",
        pwaUrl: "https://bot.example.com/",
      },
      geminiFallbackModel: "gemini-3.8-flash",
      siriBotId: "siri-voice",
      shortcuts: [
        {
          slug: "ask-antigravity",
          name: "Ask Antigravity",
          description: "Primary Antigravity ACP on Mac",
          downloadUrl: "/api/siri/shortcuts/ask-antigravity.shortcut",
        },
      ],
      signingSupported: true,
    });

    render(<ConnectPhoneModal open={true} onClose={() => {}} />);

    // Default PWA tab shows PIN
    await waitFor(() => {
      expect(screen.getByText("123456")).toBeDefined();
    });

    // Switch to Siri & Push Hub tab
    const siriTab = screen.getByText("Siri & Push Hub");
    fireEvent.click(siriTab);

    await waitFor(() => {
      expect(screen.getByText("Ask Antigravity")).toBeDefined();
      expect(screen.getByText("iPhone SE Web Push")).toBeDefined();
      expect(screen.getByPlaceholderText("https://bot.yourdomain.com")).toBeDefined();
    });
  });
});
