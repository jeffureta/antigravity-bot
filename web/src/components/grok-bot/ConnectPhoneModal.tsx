import { useEffect, useState } from "react";
import QRCode from "qrcode";
import type { DaemonHealth, PairingInfoResponse, SiriSetupInfo } from "../../../../shared/types";
import { antigravityApi } from "../../lib/api/antigravityClient";
import { GrokBotIcon } from "./GrokBotIcon";

export function ConnectPhoneModal({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const [activeTab, setActiveTab] = useState<"pwa" | "siri">("pwa");
  const [pairing, setPairing] = useState<PairingInfoResponse | null>(null);
  const [siriSetup, setSiriSetup] = useState<SiriSetupInfo | null>(null);
  const [health, setHealth] = useState<DaemonHealth | null>(null);
  const [qrSvg, setQrSvg] = useState<string>("");
  const [error, setError] = useState<string | null>(null);
  const [rotating, setRotating] = useState(false);
  const [publicUrlInput, setPublicUrlInput] = useState("");
  const [savingUrl, setSavingUrl] = useState(false);
  const [pushStatus, setPushStatus] = useState<string | null>(null);

  const load = async () => {
    setError(null);
    try {
      const [p, h, s] = await Promise.all([
        antigravityApi.getPairingInfo(),
        antigravityApi.getHealth(),
        antigravityApi.getSiriSetup().catch(() => null),
      ]);
      setPairing(p);
      setHealth(h);
      setSiriSetup(s);
      if (s?.publicUrl) {
        setPublicUrlInput(s.publicUrl);
      }
      const svg = await QRCode.toString(p.endpoints.pairingUrl, {
        type: "svg",
        margin: 1,
        width: 196,
      });
      setQrSvg(svg);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load pairing details");
    }
  };

  useEffect(() => {
    if (!open) return;
    void load();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const rotate = async () => {
    setRotating(true);
    try {
      const next = await antigravityApi.rotatePairing();
      setPairing(next);
      const svg = await QRCode.toString(next.endpoints.pairingUrl, {
        type: "svg",
        margin: 1,
        width: 196,
      });
      setQrSvg(svg);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to rotate PIN");
    } finally {
      setRotating(false);
    }
  };

  return (
    <div
      aria-modal="true"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-md"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      role="dialog"
    >
      <div
        className="w-full max-w-md rounded-2xl border border-[var(--grok-bot-border-default)] bg-[color-mix(in_srgb,var(--grok-bot-bg-elevated)_90%,transparent)] p-5 text-[color:var(--cursor-text-primary)] shadow-2xl backdrop-blur-2xl"
        data-modal-card=""
      >
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 className="text-[16px] font-semibold text-[color:var(--cursor-text-primary)]">
              Connect iPhone / PWA
            </h2>
            <p className="text-[12px] text-[color:var(--cursor-text-secondary)]">
              Scan on home Wi-Fi or Tailscale, then tap Share → Add to Home Screen.
            </p>
          </div>
          <button
            aria-label="Close"
            className="baby-grok-bot-window-action"
            onClick={onClose}
            type="button"
          >
            <GrokBotIcon name="close" size={15} />
          </button>
        </div>

        <div className="mt-3 flex gap-2 border-b border-[var(--grok-bot-border-default)] pb-2 text-[13px]">
          <button
            className={`rounded-lg px-3 py-1 font-medium transition ${
              activeTab === "pwa"
                ? "bg-[var(--grok-bot-bg-tertiary)] text-[color:var(--cursor-text-primary)]"
                : "text-[color:var(--cursor-text-secondary)] hover:text-[color:var(--cursor-text-primary)]"
            }`}
            onClick={() => setActiveTab("pwa")}
            type="button"
          >
            Phone PWA
          </button>
          <button
            className={`rounded-lg px-3 py-1 font-medium transition ${
              activeTab === "siri"
                ? "bg-[var(--grok-bot-bg-tertiary)] text-[color:var(--cursor-text-primary)]"
                : "text-[color:var(--cursor-text-secondary)] hover:text-[color:var(--cursor-text-primary)]"
            }`}
            onClick={() => setActiveTab("siri")}
            type="button"
          >
            Siri & Push Hub
          </button>
        </div>

        {error ? (
          <p className="mt-3 rounded-lg bg-red-500/15 p-2.5 text-[12px] text-[color:var(--grok-bot-text-danger)]">
            {error}
          </p>
        ) : null}

        {pairing && activeTab === "pwa" ? (
          <div className="mt-4 space-y-4">
            <div className="flex flex-col items-center gap-2 rounded-xl bg-white p-3">
              <div
                aria-label="Phone pairing QR code"
                className="[&_svg]:block [&_svg]:h-44 [&_svg]:w-44"
                dangerouslySetInnerHTML={{ __html: qrSvg }}
              />
            </div>

            <div className="space-y-1.5 rounded-xl border border-[var(--grok-bot-border-default)] bg-[var(--grok-bot-bg-tertiary)] p-3 text-[12px]">
              <div className="flex justify-between gap-2">
                <span className="text-[color:var(--cursor-text-secondary)]">6-Digit PIN</span>
                <span className="font-mono text-[14px] font-semibold tracking-widest text-[color:var(--cursor-text-primary)]">
                  {pairing.pin}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-[color:var(--cursor-text-secondary)]">Wi-Fi LAN</span>
                <span className="truncate font-mono text-[color:var(--cursor-text-primary)]">
                  {pairing.endpoints.ipUrl}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-[color:var(--cursor-text-secondary)]">mDNS (.local)</span>
                <span className="truncate font-mono text-[color:var(--cursor-text-primary)]">
                  {pairing.endpoints.mDnsUrl}
                </span>
              </div>
              {pairing.endpoints.tailscaleUrl ? (
                <div className="flex justify-between gap-2">
                  <span className="text-[color:var(--cursor-text-secondary)]">Tailscale HTTPS</span>
                  <span className="truncate font-mono text-[color:var(--cursor-text-primary)]">
                    {pairing.endpoints.tailscaleUrl}
                  </span>
                </div>
              ) : null}
            </div>

            {health ? (
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[color:var(--cursor-text-secondary)]">
                <span>
                  Server RSS: {health.rssMb} MB · Workers: {health.activeWorkers}/
                  {health.maxConcurrentWorkers}
                </span>
                <span>
                  Free RAM: {health.memoryHeadroomMb ?? "?"} MB
                </span>
              </div>
            ) : null}

            <div className="flex items-center justify-end gap-2">
              <button
                className="baby-grok-bot-card-action"
                data-variant="secondary"
                disabled={rotating}
                onClick={() => void rotate()}
                type="button"
              >
                {rotating ? "Rotating..." : "Rotate PIN & Sign Out Phones"}
              </button>
              <button
                className="baby-grok-bot-card-action"
                data-variant="primary"
                onClick={onClose}
                type="button"
              >
                Done
              </button>
            </div>
          </div>
        ) : siriSetup && activeTab === "siri" ? (
          <div className="mt-4 space-y-4">
            <div className="space-y-2 rounded-xl border border-[var(--grok-bot-border-default)] bg-[var(--grok-bot-bg-tertiary)] p-3 text-[12px]">
              <div>
                <label className="block text-[11px] text-[color:var(--cursor-text-secondary)]">
                  Cloudflare Tunnel Public URL (e.g. https://bot.yourdomain.com)
                </label>
                <div className="mt-1 flex gap-2">
                  <input
                    className="flex-1 rounded-lg border border-[var(--grok-bot-border-default)] bg-[var(--grok-bot-bg-elevated)] px-2.5 py-1 font-mono text-[12px] text-[color:var(--cursor-text-primary)]"
                    onChange={(e) => setPublicUrlInput(e.target.value)}
                    placeholder="https://bot.yourdomain.com"
                    value={publicUrlInput}
                  />
                  <button
                    className="baby-grok-bot-card-action"
                    data-variant="secondary"
                    disabled={savingUrl}
                    onClick={async () => {
                      setSavingUrl(true);
                      try {
                        await antigravityApi.updateSiriConfig(publicUrlInput.trim() || null);
                        await load();
                      } finally {
                        setSavingUrl(false);
                      }
                    }}
                    type="button"
                  >
                    Save
                  </button>
                </div>
              </div>

              <div className="flex justify-between gap-2 pt-1">
                <span className="text-[color:var(--cursor-text-secondary)]">Siri Bearer Token</span>
                <span className="font-mono text-[11px] text-[color:var(--cursor-text-primary)]">
                  {siriSetup.siriToken.slice(0, 10)}...{siriSetup.siriToken.slice(-6)}
                </span>
              </div>
            </div>

            <div>
              <h4 className="text-[13px] font-semibold text-[color:var(--cursor-text-primary)]">
                Signed Apple Shortcuts (AirDrop or Tap to Install)
              </h4>
              <div className="mt-2 space-y-2">
                {siriSetup.shortcuts.map((sc) => (
                  <div
                    key={sc.slug}
                    className="flex items-center justify-between gap-2 rounded-xl border border-[var(--grok-bot-border-default)] bg-[var(--grok-bot-bg-tertiary)] p-2.5"
                  >
                    <div className="min-w-0">
                      <div className="font-medium text-[13px] text-[color:var(--cursor-text-primary)]">
                        {sc.name}
                      </div>
                      <div className="truncate text-[11px] text-[color:var(--cursor-text-secondary)]">
                        {sc.description}
                      </div>
                    </div>
                    <a
                      className="baby-grok-bot-card-action inline-flex items-center"
                      data-variant="secondary"
                      download={`${sc.name}.shortcut`}
                      href={sc.downloadUrl}
                    >
                      Download
                    </a>
                  </div>
                ))}
              </div>
            </div>

            <div className="space-y-1.5 rounded-xl border border-[var(--grok-bot-border-default)] bg-[var(--grok-bot-bg-tertiary)] p-3 text-[12px]">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-[color:var(--cursor-text-primary)]">
                  iPhone SE Web Push
                </span>
                <button
                  className="baby-grok-bot-card-action"
                  data-variant="secondary"
                  onClick={async () => {
                    try {
                      const res = await antigravityApi.sendTestPush(
                        "Antigravity Hub Online",
                        "2-way connection active from your Mac server!",
                      );
                      setPushStatus(`Sent: ${res.deliveredCount} delivered`);
                    } catch (err) {
                      setPushStatus("Push error");
                    }
                  }}
                  type="button"
                >
                  Test Push
                </button>
              </div>
              <p className="text-[11px] text-[color:var(--cursor-text-secondary)]">
                Add this PWA to Home Screen on your iPhone SE to receive native task completions and approval cards.
              </p>
              {pushStatus ? (
                <div className="text-[11px] text-[color:var(--grok-bot-text-accent)]">{pushStatus}</div>
              ) : null}
            </div>

            <div className="flex items-center justify-end gap-2">
              <button
                className="baby-grok-bot-card-action"
                data-variant="primary"
                onClick={onClose}
                type="button"
              >
                Done
              </button>
            </div>
          </div>
        ) : !error ? (
          <p className="mt-4 text-[13px] text-[color:var(--cursor-text-secondary)]">
            Loading pairing details...
          </p>
        ) : null}
      </div>
    </div>
  );
}
