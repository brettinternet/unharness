import type { CreatePairingCodeResponse, DeviceSummary } from "@unharness/protocol";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPairingCode, listPairedDevices, revokePairedDevice } from "../lib/devices";
import { useFocusTrap } from "../lib/focus-trap";
import type { QrSvgData } from "../lib/qr";
import { useCopyFeedback } from "../lib/useCopyFeedback";
import type { BackendState } from "../state/store";

export interface DeviceManagementSectionProps {
  backend: BackendState;
  onSubDialogChange?: (open: boolean) => void;
}

function formatDeviceLastSeen(device: DeviceSummary, nowMs: number): string {
  const iso = device.last_seen_at ?? device.created_at;
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) {
    return device.last_seen_at ? "Seen recently" : "Paired";
  }
  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (diffSec < 60) {
    return device.last_seen_at ? "Active now" : "Paired just now";
  }
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) {
    return `${diffMin}m ago`;
  }
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) {
    return `${diffHours}h ago`;
  }
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays < 30) {
    return `${diffDays}d ago`;
  }
  return new Date(ts).toLocaleDateString();
}

const rowButton =
  "touch-target state-transition rounded-xl border border-[var(--border-strong)] bg-[var(--surface-elevated)] px-3 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--surface-subtle)] disabled:opacity-50";

export function DeviceManagementSection({
  backend,
  onSubDialogChange,
}: DeviceManagementSectionProps) {
  const enabled = backend.capabilities.device_admin === true && backend.scopes.includes("admin");

  const [devices, setDevices] = useState<DeviceSummary[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const [revokeTarget, setRevokeTarget] = useState<DeviceSummary | null>(null);
  const [revokeBusy, setRevokeBusy] = useState(false);
  const [revokeError, setRevokeError] = useState<string | null>(null);

  const [addOpen, setAddOpen] = useState(false);
  const [includeAdmin, setIncludeAdmin] = useState(false);
  const [mintBusy, setMintBusy] = useState(false);
  const [mintError, setMintError] = useState<string | null>(null);
  const [minted, setMinted] = useState<CreatePairingCodeResponse | null>(null);
  const [qrSvg, setQrSvg] = useState<QrSvgData | null>(null);
  const [clearedReason, setClearedReason] = useState<"expired" | "hidden" | null>(null);
  const [secondsLeft, setSecondsLeft] = useState(0);

  const revokeDialogRef = useRef<HTMLDivElement | null>(null);
  const addDialogRef = useRef<HTMLDivElement | null>(null);

  const { copied, copy } = useCopyFeedback(minted?.pair_url ?? "");

  const anySubDialogOpen = revokeTarget !== null || addOpen;

  useEffect(() => {
    onSubDialogChange?.(anySubDialogOpen);
  }, [anySubDialogOpen, onSubDialogChange]);

  useEffect(() => {
    return () => {
      onSubDialogChange?.(false);
    };
  }, [onSubDialogChange]);

  useFocusTrap(revokeDialogRef, { active: revokeTarget !== null });
  useFocusTrap(addDialogRef, { active: addOpen });

  const refreshDevices = useCallback(async () => {
    if (!enabled) return;
    setLoading(true);
    setLoadError(null);
    try {
      const next = await listPairedDevices(backend.origin);
      setDevices(next);
      setNowMs(Date.now());
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "Could not load devices");
    } finally {
      setLoading(false);
    }
  }, [backend.origin, enabled]);

  useEffect(() => {
    if (!enabled) {
      setDevices(null);
      return;
    }
    void refreshDevices();
  }, [enabled, refreshDevices]);

  const clearMintedSecret = useCallback((reason: "expired" | "hidden" | null) => {
    setMinted(null);
    setQrSvg(null);
    setSecondsLeft(0);
    setClearedReason(reason);
  }, []);

  const closeAddDialog = useCallback(() => {
    setAddOpen(false);
    setIncludeAdmin(false);
    setMintError(null);
    clearMintedSecret(null);
  }, [clearMintedSecret]);

  // Esc closes the topmost device sub-dialog.
  useEffect(() => {
    if (!anySubDialogOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      if (revokeTarget !== null) {
        if (!revokeBusy) {
          setRevokeTarget(null);
          setRevokeError(null);
        }
        return;
      }
      if (addOpen) {
        closeAddDialog();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [addOpen, anySubDialogOpen, closeAddDialog, revokeBusy, revokeTarget]);

  // Clear minted QR + pairing link immediately on expiry.
  useEffect(() => {
    if (!minted) return;
    const expiresAtMs = Date.parse(minted.expires_at);
    if (!Number.isFinite(expiresAtMs)) {
      clearMintedSecret("expired");
      return;
    }

    const tick = () => {
      const remaining = Math.ceil((expiresAtMs - Date.now()) / 1000);
      if (remaining <= 0) {
        clearMintedSecret("expired");
        return;
      }
      setSecondsLeft(remaining);
    };

    tick();
    const interval = setInterval(tick, 500);
    return () => clearInterval(interval);
  }, [clearMintedSecret, minted]);

  // Clear minted QR + pairing link immediately whenever the app is hidden or backgrounded.
  useEffect(() => {
    if (!minted) return;
    const handleVisibility = () => {
      if (document.visibilityState === "hidden") {
        clearMintedSecret("hidden");
      }
    };
    const handlePageHide = () => {
      clearMintedSecret("hidden");
    };
    document.addEventListener("visibilitychange", handleVisibility);
    window.addEventListener("pagehide", handlePageHide);
    return () => {
      document.removeEventListener("visibilitychange", handleVisibility);
      window.removeEventListener("pagehide", handlePageHide);
    };
  }, [clearMintedSecret, minted]);

  const handleConfirmRevoke = useCallback(async () => {
    if (!revokeTarget || revokeBusy) return;
    setRevokeBusy(true);
    setRevokeError(null);
    try {
      await revokePairedDevice(backend.origin, revokeTarget.device_id);
      setDevices((prev) =>
        prev ? prev.filter((d) => d.device_id !== revokeTarget.device_id) : prev,
      );
      setRevokeTarget(null);
    } catch (err) {
      setRevokeError(err instanceof Error ? err.message : "Could not revoke device");
    } finally {
      setRevokeBusy(false);
    }
  }, [backend.origin, revokeBusy, revokeTarget]);

  const handleGeneratePairingLink = useCallback(async () => {
    if (mintBusy) return;
    setMintBusy(true);
    setMintError(null);
    setClearedReason(null);
    try {
      const scopes = includeAdmin
        ? [...backend.scopes]
        : backend.scopes.filter((scope) => scope !== "admin");
      const [created, qrModule] = await Promise.all([
        createPairingCode(backend.origin, scopes.length > 0 ? { scopes } : {}),
        import("../lib/qr"),
      ]);
      const expiresAtMs = Date.parse(created.expires_at);
      if (Number.isFinite(expiresAtMs) && expiresAtMs <= Date.now()) {
        clearMintedSecret("expired");
        return;
      }
      setMinted(created);
      setQrSvg(qrModule.encodeQrSvg(created.pair_url));
    } catch (err) {
      setMintError(err instanceof Error ? err.message : "Could not create pairing link");
    } finally {
      setMintBusy(false);
    }
  }, [backend.origin, backend.scopes, clearMintedSecret, includeAdmin, mintBusy]);

  if (!enabled) {
    return null;
  }

  return (
    <>
      <section data-testid="devices-settings-section">
        <div className="flex items-center justify-between px-4 pb-1.5">
          <h2 className="text-xs font-medium uppercase tracking-wide text-[var(--text-muted)]">
            Devices
          </h2>
          <button
            type="button"
            data-testid="devices-refresh-button"
            disabled={loading}
            onClick={() => {
              void refreshDevices();
            }}
            className="text-xs font-medium text-[var(--accent)] hover:underline disabled:opacity-50"
          >
            {loading ? "Refreshing…" : "Refresh"}
          </button>
        </div>

        <div className="divide-y divide-[var(--border-subtle)] overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)]">
          {loadError ? (
            <p role="alert" className="px-4 py-3 text-xs text-[var(--attention)]">
              {loadError}
            </p>
          ) : devices === null ? (
            <div className="px-4 py-3 text-sm text-[var(--text-muted)]">Loading devices…</div>
          ) : devices.length === 0 ? (
            <div className="px-4 py-3 text-sm text-[var(--text-muted)]">No paired devices</div>
          ) : (
            devices.map((device) => (
              <div
                key={device.device_id}
                data-testid="device-row"
                data-device-id={device.device_id}
                data-current={device.current ? "true" : "false"}
                className="flex min-h-14 items-center justify-between gap-3 px-4 py-2.5 text-sm"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="truncate font-medium text-[var(--text-primary)]">
                      {device.device_name}
                    </span>
                    {device.current ? (
                      <span
                        data-testid="device-current-badge"
                        className="shrink-0 rounded-full bg-[var(--surface-subtle)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-secondary)]"
                      >
                        This device
                      </span>
                    ) : null}
                  </div>
                  <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[var(--text-muted)]">
                    <span
                      data-testid="device-last-seen"
                      title={device.last_seen_at ?? device.created_at}
                    >
                      {formatDeviceLastSeen(device, nowMs)}
                    </span>
                    <span>·</span>
                    <span className="font-mono text-[11px]">
                      {device.credential} · {device.scopes.join(", ")}
                    </span>
                  </div>
                </div>
                {!device.current ? (
                  <button
                    type="button"
                    data-testid="device-revoke-button"
                    onClick={() => {
                      setRevokeError(null);
                      setRevokeTarget(device);
                    }}
                    className="touch-target state-transition shrink-0 rounded-xl border border-[var(--border-strong)] bg-[var(--surface-elevated)] px-3 text-xs font-medium text-[var(--attention)] hover:bg-[var(--attention-subtle)]"
                  >
                    Revoke
                  </button>
                ) : null}
              </div>
            ))
          )}

          <div className="p-2">
            <button
              type="button"
              data-testid="add-device-button"
              onClick={() => {
                setMintError(null);
                setClearedReason(null);
                setAddOpen(true);
              }}
              className="touch-target state-transition w-full rounded-xl px-3 text-left text-sm font-medium text-[var(--accent)] hover:bg-[var(--surface-subtle)]"
            >
              Add device…
            </button>
          </div>
        </div>
      </section>

      {revokeTarget ? (
        <div
          ref={revokeDialogRef}
          tabIndex={-1}
          data-testid="revoke-device-confirm-dialog"
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="revoke-device-title"
          className="fixed inset-0 z-50 flex items-center justify-center px-4"
        >
          <div className="fixed inset-0 bg-black/45" aria-hidden="true" />
          <div className="relative w-full max-w-sm rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-5 shadow-lg">
            <h2 id="revoke-device-title" className="text-lg font-semibold">
              Revoke {revokeTarget.device_name}?
            </h2>
            <p className="mt-2 text-sm text-[var(--text-secondary)]">
              This device will be signed out immediately and its push notifications removed.
            </p>
            {revokeError ? (
              <p role="alert" className="mt-3 text-sm text-[var(--attention)]">
                {revokeError}
              </p>
            ) : null}
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                disabled={revokeBusy}
                onClick={() => {
                  setRevokeTarget(null);
                  setRevokeError(null);
                }}
                className="touch-target state-transition rounded-xl border border-[var(--border-strong)] bg-[var(--surface-elevated)] px-4 text-sm font-medium hover:bg-[var(--surface-subtle)] disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                data-testid="revoke-device-confirm-button"
                disabled={revokeBusy}
                onClick={() => {
                  void handleConfirmRevoke();
                }}
                className="touch-target state-transition rounded-xl bg-[var(--attention)] px-4 text-sm font-medium text-white hover:opacity-90 disabled:opacity-50"
              >
                {revokeBusy ? "Revoking…" : "Revoke"}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {addOpen ? (
        <div
          ref={addDialogRef}
          tabIndex={-1}
          data-testid="add-device-dialog"
          role="dialog"
          aria-modal="true"
          aria-labelledby="add-device-title"
          className="fixed inset-0 z-50 flex items-center justify-center px-4"
        >
          <div className="fixed inset-0 bg-black/45" aria-hidden="true" />
          <div className="relative w-full max-w-sm rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-5 shadow-lg">
            <h2 id="add-device-title" className="text-lg font-semibold">
              Add device
            </h2>

            {minted && qrSvg ? (
              <div className="mt-4 flex flex-col items-center gap-3">
                <div className="rounded-xl bg-white p-2 shadow-sm">
                  <svg
                    data-testid="pairing-qr-code"
                    role="img"
                    aria-label="Pairing QR code"
                    viewBox={`0 0 ${qrSvg.size} ${qrSvg.size}`}
                    width={200}
                    height={200}
                    shapeRendering="crispEdges"
                  >
                    <rect width={qrSvg.size} height={qrSvg.size} fill="#ffffff" />
                    <path d={qrSvg.path} fill="#000000" />
                  </svg>
                </div>

                <div
                  data-testid="pairing-countdown"
                  className="text-xs font-medium text-[var(--text-secondary)]"
                >
                  Expires in {secondsLeft}s
                </div>

                <div className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-subtle)] px-3 py-2">
                  <code
                    data-testid="pairing-link-value"
                    className="block break-all font-mono text-[11px] text-[var(--text-primary)]"
                  >
                    {minted.pair_url}
                  </code>
                </div>

                <div className="flex w-full items-center justify-end gap-2">
                  <button
                    type="button"
                    data-testid="copy-pairing-link-button"
                    onClick={copy}
                    className={rowButton}
                  >
                    {copied ? "Copied" : "Copy link"}
                  </button>
                  <button
                    type="button"
                    data-testid="close-add-device-button"
                    onClick={closeAddDialog}
                    className="touch-target state-transition rounded-xl bg-[var(--accent)] px-4 text-sm font-medium text-white hover:opacity-90"
                  >
                    Done
                  </button>
                </div>
              </div>
            ) : (
              <div className="mt-4 flex flex-col gap-4">
                {clearedReason === "expired" ? (
                  <p
                    data-testid="pairing-cleared-status"
                    className="text-sm text-[var(--attention)]"
                  >
                    Pairing link expired.
                  </p>
                ) : clearedReason === "hidden" ? (
                  <p
                    data-testid="pairing-cleared-status"
                    className="text-sm text-[var(--text-secondary)]"
                  >
                    Pairing link cleared when hidden.
                  </p>
                ) : null}

                <label className="flex min-h-11 cursor-pointer items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] px-3 py-2 text-sm">
                  <span className="text-[var(--text-primary)]">Allow device management</span>
                  <input
                    type="checkbox"
                    data-testid="pair-include-admin-toggle"
                    checked={includeAdmin}
                    onChange={(event) => setIncludeAdmin(event.target.checked)}
                    className="h-4 w-4 accent-[var(--accent)]"
                  />
                </label>

                {mintError ? (
                  <p role="alert" className="text-sm text-[var(--attention)]">
                    {mintError}
                  </p>
                ) : null}

                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    disabled={mintBusy}
                    onClick={closeAddDialog}
                    className="touch-target state-transition rounded-xl border border-[var(--border-strong)] bg-[var(--surface-elevated)] px-4 text-sm font-medium hover:bg-[var(--surface-subtle)] disabled:opacity-50"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    data-testid="generate-pairing-link-button"
                    disabled={mintBusy}
                    onClick={() => {
                      void handleGeneratePairingLink();
                    }}
                    className="touch-target state-transition rounded-xl bg-[var(--accent)] px-4 text-sm font-medium text-white hover:opacity-90 disabled:opacity-50"
                  >
                    {mintBusy ? "Generating…" : "Generate pairing link"}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      ) : null}
    </>
  );
}
