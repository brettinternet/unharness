import { type FormEvent, useEffect, useState } from "react";
import { keepPairingInput, keptPairingInput, PAIR_LOAD_ERROR } from "../lib/pairing-boot";

export interface PairingScreenProps {
  busy: boolean;
  error: string | null;
  retryAfterUntil?: number | null;
  onSubmitPairing: (rawInput: string) => void;
}

function remainingCooldownSeconds(
  retryAfterUntil: number | null | undefined,
  nowMs: number,
): number {
  if (!retryAfterUntil || retryAfterUntil <= nowMs) return 0;
  return Math.max(0, Math.ceil((retryAfterUntil - nowMs) / 1000));
}

export function PairingScreen({
  busy,
  error,
  retryAfterUntil = null,
  onSubmitPairing,
}: PairingScreenProps) {
  const kept = keptPairingInput();
  const [input, setInput] = useState(kept ?? "");
  // A link opened while this screen is up replaces what it shows.
  useEffect(() => {
    if (kept !== null) setInput(kept);
  }, [kept]);
  // After the recovery reload only the kept input says that loading failed.
  const shownError = error ?? (kept === null || busy ? null : PAIR_LOAD_ERROR);
  const [cooldownSeconds, setCooldownSeconds] = useState(() =>
    remainingCooldownSeconds(retryAfterUntil, Date.now()),
  );

  useEffect(() => {
    const next = remainingCooldownSeconds(retryAfterUntil, Date.now());
    setCooldownSeconds(next);
    if (next <= 0) return;

    const timer = window.setInterval(() => {
      const remaining = remainingCooldownSeconds(retryAfterUntil, Date.now());
      setCooldownSeconds(remaining);
      if (remaining <= 0) {
        window.clearInterval(timer);
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [retryAfterUntil]);

  const throttled = cooldownSeconds > 0;

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || throttled) return;
    onSubmitPairing(input);
  }

  return (
    <main className="app-shell flex flex-col items-center justify-center px-4">
      <div className="w-full max-w-[24rem]">
        <div className="flex items-center gap-2.5">
          <img src="/icons/icon.svg" alt="" className="h-8 w-8 rounded-lg" />
          <h1 className="text-lg font-semibold tracking-tight text-[var(--text-primary)]">
            Unharness
          </h1>
        </div>

        <form onSubmit={handleSubmit} className="mt-4 flex flex-col gap-3">
          <input
            id="pairing-input"
            type="text"
            name="pairing"
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
            aria-label="Pairing link or code"
            placeholder="Pairing link or code"
            value={input}
            onChange={(event) => {
              setInput(event.target.value);
              if (!event.target.value) keepPairingInput(null);
            }}
            disabled={busy}
            className="touch-target w-full rounded-xl border border-[var(--border-strong)] bg-[var(--surface-elevated)] px-3.5 text-base text-[var(--text-primary)] placeholder:text-[var(--text-muted)] disabled:opacity-60"
          />
          {shownError ? (
            <p role="alert" className="text-sm text-[var(--attention)]">
              {shownError}
            </p>
          ) : null}
          <button
            type="submit"
            disabled={busy || throttled || input.trim().length === 0}
            className="touch-target state-transition rounded-xl bg-[var(--accent)] px-4 text-base font-medium text-[var(--accent-fg)] hover:bg-[var(--accent-hover)] disabled:opacity-40"
          >
            {busy ? "Pairing…" : throttled ? `Wait ${cooldownSeconds}s` : "Pair"}
          </button>
        </form>
      </div>
    </main>
  );
}

export function InsecureTransportScreen({ message }: { message: string }) {
  return (
    <main className="app-shell flex flex-col items-center justify-center px-4">
      <div
        role="alert"
        className="w-full max-w-[26rem] rounded-2xl border border-[var(--attention-border)] bg-[var(--attention-subtle)] p-5 text-[var(--attention-fg)]"
      >
        <h1 className="text-lg font-semibold">HTTPS required</h1>
        <p className="mt-2 text-sm">{message}</p>
      </div>
    </main>
  );
}
