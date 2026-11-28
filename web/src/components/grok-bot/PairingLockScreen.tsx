import { useState, type FormEvent } from "react";
import { antigravityApi } from "../../lib/api/antigravityClient";

export function PairingLockScreen({
  onPaired,
  initialError,
}: {
  onPaired: () => void;
  initialError?: string | null;
}) {
  const [pin, setPin] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(initialError ?? null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!pin.trim() || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      await antigravityApi.pairWithPin(pin.trim());
      onPaired();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Pairing failed");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex min-h-dvh w-full items-center justify-center bg-[#07080e] p-6 text-white">
      <form
        className="w-full max-w-sm rounded-3xl border border-white/10 bg-white/[0.04] p-6 shadow-2xl backdrop-blur-xl"
        onSubmit={(e) => void submit(e)}
      >
        <div className="mb-4 flex items-center gap-3">
          <div className="flex size-10 items-center justify-center rounded-2xl bg-blue-500/20 text-blue-400">
            ✦
          </div>
          <div>
            <h1 className="text-[17px] font-semibold tracking-tight">Antigravity Bot</h1>
            <p className="text-[12px] text-white/60">Pair this device with your Mac</p>
          </div>
        </div>

        <label className="block text-[12px] text-white/70">
          6-Digit Pairing PIN
          <input
            aria-label="6-Digit Pairing PIN"
            autoComplete="one-time-code"
            autoFocus
            className="mt-1.5 h-12 w-full rounded-xl border border-white/15 bg-black/40 px-4 text-center font-mono text-[20px] tracking-[0.35em] text-white outline-none focus:border-blue-400"
            inputMode="numeric"
            maxLength={6}
            onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 6))}
            placeholder="000000"
            value={pin}
          />
        </label>

        {error ? (
          <p className="mt-3 rounded-lg bg-red-500/15 px-3 py-2 text-[12px] text-red-300">
            {error}
          </p>
        ) : null}

        <button
          className="mt-4 h-11 w-full rounded-xl bg-blue-500 text-[14px] font-medium text-white transition hover:bg-blue-400 disabled:opacity-40"
          disabled={pin.length < 6 || submitting}
          type="submit"
        >
          {submitting ? "Pairing..." : "Pair Device"}
        </button>

        <p className="mt-3 text-center text-[11px] text-white/45">
          Run <code className="text-white/75">agybot pair</code> on your Mac or scan the QR code.
        </p>
      </form>
    </div>
  );
}
