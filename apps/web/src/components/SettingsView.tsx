import {
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { formatAltShortcut, formatPrimaryShortcut, getSettingsShortcutLabel } from "../lib/a11y";
import { useFocusTrap } from "../lib/focus-trap";
import {
  createInteractiveDragHandlers,
  getEdgeSwipeGuardPx,
  readElementTransformOffset,
} from "../lib/gestures";
import {
  resolveEffectiveLiveVoiceSelection,
  saveLiveVoicePreference,
} from "../lib/live-voice-prefs";
import { useEnterTransition } from "../lib/motion";
import {
  disablePushNotifications,
  enablePushNotifications,
  loadPushUiState,
  type PushUiState,
  setPushPreviewsEnabled,
} from "../lib/push";
import {
  type DarkVariant,
  type DensityPreference,
  getStoredDarkVariant,
  getStoredDensity,
  getStoredRunTelemetry,
  getStoredTextSize,
  getStoredTheme,
  getStoredThinkingVisibility,
  setDarkVariantPreference,
  setDensityPreference,
  setRunTelemetryPreference,
  setTextSizePreference,
  setThemePreference,
  setThinkingVisibilityPreference,
  type TextSizePreference,
  type ThemePreference,
  type ThinkingVisibilityPreference,
} from "../lib/theme";
import { transitionThemeChange } from "../lib/theme-transition";
import { CLIENT_VERSION } from "../lib/version";
import { resolveEffectiveSttModel, saveStoredSttModel } from "../lib/voice";
import { resolveEffectiveTtsSelection, saveStoredTtsPreference } from "../lib/voice-tts";
import type { BackendState } from "../state/store";
import { DeviceManagementSection } from "./DeviceManagementSection";
import { ChevronLeftIcon, ChevronRightIcon, CloseIcon } from "./Icons";
import { SecondaryBackendsSection } from "./SecondaryBackendsSection";
import { CONNECTION_LABEL } from "./SessionSwitcher";
import { Switch } from "./Switch";

export interface SettingsViewProps {
  backend: BackendState;
  secondaryBackends?: readonly BackendState[];
  unpairBusy: boolean;
  unpairError: string | null;
  visualState?: "open" | "closed";
  onAddSecondaryBackend?: (
    rawInput: string,
  ) => Promise<{ ok: true } | { ok: false; error: string }>;
  onRemoveSecondaryBackend?: (
    backendId: string,
  ) => Promise<{ ok: true } | { ok: false; error: string }>;
  onRetrySecondaryBackend?: (backendId: string) => void;
  /** Present only when a connected backend advertises `usage_summary`. */
  onOpenUsage?: () => void;
  /** Another overlay (the Usage view) sits on top and owns focus and `Esc`. */
  covered?: boolean;
  onUnpair: () => void;
  onClose: () => void;
}

const THEME_OPTIONS: { value: ThemePreference; label: string }[] = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

const TEXT_SIZE_OPTIONS: { value: TextSizePreference; label: string }[] = [
  { value: "small", label: "Small" },
  { value: "default", label: "Default" },
  { value: "large", label: "Large" },
];

const DENSITY_OPTIONS: { value: DensityPreference; label: string }[] = [
  { value: "comfortable", label: "Comfortable" },
  { value: "compact", label: "Compact" },
];

const THINKING_VISIBILITY_OPTIONS: { value: ThinkingVisibilityPreference; label: string }[] = [
  { value: "off", label: "Off" },
  { value: "folded", label: "Folded" },
  { value: "open", label: "Open" },
];

function getTapOrigin(event: ReactMouseEvent<HTMLButtonElement>): { x: number; y: number } {
  if (event.clientX !== 0 || event.clientY !== 0) {
    return { x: event.clientX, y: event.clientY };
  }
  const rect = event.currentTarget.getBoundingClientRect();
  return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
}

function getShortcuts(): [string, string][] {
  return [
    ["Send", "Enter"],
    ["New line", "Shift+Enter"],
    ["Queue follow-up", formatAltShortcut("Enter")],
    ["Recall sent prompts", "↑ / ↓"],
    ["Search sent prompts", "Ctrl+R"],
    ["Stop run", formatPrimaryShortcut(".")],
    ["Focus composer & commands", "/"],
    ["Search thread", formatPrimaryShortcut("F")],
    ["Command palette", formatPrimaryShortcut("K")],
    ["Settings", getSettingsShortcutLabel()],
    ["Start or focus Live Voice", formatPrimaryShortcut("Shift+L")],
    ["Mute / unmute Live Voice", "Space"],
    ["Focus Needs You", formatPrimaryShortcut("Shift+Y")],
    ["Close overlay or mark read", "Esc"],
  ];
}

function LiveVoiceSettingsSection({ backend }: { backend: BackendState }) {
  const modelSelectId = useId();
  const voiceSelectId = useId();
  const cap =
    backend.capabilities.live_voice && typeof backend.capabilities.live_voice === "object"
      ? backend.capabilities.live_voice
      : null;
  const models = cap?.models ?? [];

  const [selection, setSelection] = useState(() =>
    resolveEffectiveLiveVoiceSelection(backend.backendId, cap),
  );

  useEffect(() => {
    setSelection(resolveEffectiveLiveVoiceSelection(backend.backendId, cap));
  }, [backend.backendId, cap]);

  const activeModel =
    models.length > 0
      ? (models.find((m) => m.id === selection.model) ??
        models.find((m) => m.id === cap?.default_model) ??
        models[0])
      : undefined;
  const voices = activeModel ? activeModel.voices : (cap?.voices ?? []);
  const activeVoice =
    voices.length === 0
      ? ""
      : (voices.find((v) => v.id === selection.voice)?.id ??
        activeModel?.default_voice ??
        cap?.default_voice ??
        voices[0]?.id ??
        "");

  const showModelPicker = models.length > 1;
  const showVoicePicker = voices.length > 1;
  if (!showModelPicker && !showVoicePicker) {
    return null;
  }

  return (
    <Section title="Live Voice">
      {showModelPicker && activeModel ? (
        <div
          className={`flex items-center justify-between gap-4 px-4 py-3 text-sm ${
            showVoicePicker ? "border-b border-[var(--border-subtle)]" : ""
          }`}
        >
          <label htmlFor={modelSelectId} className="shrink-0 text-[var(--text-secondary)]">
            Model
          </label>
          <div className="relative inline-flex min-w-0 items-center">
            <select
              id={modelSelectId}
              aria-label="Live Voice model"
              data-testid="live-voice-model-picker"
              value={activeModel.id}
              onChange={(event) => {
                const nextModelId = event.target.value;
                const nextModel = models.find((m) => m.id === nextModelId);
                const nextVoice =
                  nextModel && nextModel.voices.length > 0
                    ? (nextModel.voices.find((v) => v.id === activeVoice)?.id ??
                      nextModel.default_voice ??
                      nextModel.voices[0]?.id)
                    : undefined;
                const nextPref = {
                  model: nextModelId,
                  ...(nextVoice ? { voice: nextVoice } : {}),
                };
                setSelection({
                  ...nextPref,
                  transports:
                    nextModel?.transports && nextModel.transports.length > 0
                      ? nextModel.transports
                      : (cap?.transports ?? []),
                });
                saveLiveVoicePreference(backend.backendId, nextPref);
              }}
              className="touch-target state-transition min-h-10 max-w-56 appearance-none truncate rounded-xl border border-[var(--border-strong)] bg-[var(--surface-elevated)] py-1.5 pr-8 pl-3 text-base font-medium text-[var(--text-primary)] hover:bg-[var(--surface-subtle)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
            >
              {models.map((model) => (
                <option
                  key={model.id}
                  value={model.id}
                  data-testid={`live-voice-model-option-${model.id}`}
                >
                  {model.label}
                </option>
              ))}
            </select>
            <svg
              aria-hidden="true"
              viewBox="0 0 16 16"
              fill="none"
              className="pointer-events-none absolute right-2.5 h-4 w-4 text-[var(--text-secondary)]"
            >
              <path
                d="M4.5 6.5 8 10l3.5-3.5"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </div>
        </div>
      ) : null}
      {showVoicePicker ? (
        <div className="flex items-center justify-between gap-4 px-4 py-3 text-sm">
          <label htmlFor={voiceSelectId} className="shrink-0 text-[var(--text-secondary)]">
            Voice
          </label>
          <div className="relative inline-flex items-center">
            <select
              id={voiceSelectId}
              aria-label="Live Voice voice"
              data-testid="live-voice-voice-picker"
              value={activeVoice}
              onChange={(event) => {
                const nextVoice = event.target.value;
                const nextPref = {
                  ...(activeModel ? { model: activeModel.id } : {}),
                  voice: nextVoice,
                };
                setSelection((prev) => ({ ...prev, ...nextPref }));
                saveLiveVoicePreference(backend.backendId, nextPref);
              }}
              className="touch-target state-transition min-h-10 appearance-none rounded-xl border border-[var(--border-strong)] bg-[var(--surface-elevated)] py-1.5 pr-8 pl-3 text-base font-medium text-[var(--text-primary)] hover:bg-[var(--surface-subtle)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
            >
              {voices.map((voice) => (
                <option
                  key={voice.id}
                  value={voice.id}
                  data-testid={`live-voice-option-${voice.id}`}
                >
                  {voice.label}
                </option>
              ))}
            </select>
            <svg
              aria-hidden="true"
              viewBox="0 0 16 16"
              fill="none"
              className="pointer-events-none absolute right-2.5 h-4 w-4 text-[var(--text-secondary)]"
            >
              <path
                d="M4.5 6.5 8 10l3.5-3.5"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </div>
        </div>
      ) : null}
    </Section>
  );
}

function DictationSettingsSection({ backend }: { backend: BackendState }) {
  const modelSelectId = useId();
  const cap =
    backend.capabilities.voice_stt && typeof backend.capabilities.voice_stt === "object"
      ? backend.capabilities.voice_stt
      : null;
  const models = cap?.models ?? [];
  const [model, setModel] = useState(() => resolveEffectiveSttModel(backend.backendId, cap));

  useEffect(() => {
    setModel(resolveEffectiveSttModel(backend.backendId, cap));
  }, [backend.backendId, cap]);

  if (models.length < 2 || !model) {
    return null;
  }

  return (
    <Section title="Dictation">
      <div className="flex items-center justify-between gap-4 px-4 py-3 text-sm">
        <label htmlFor={modelSelectId} className="shrink-0 text-[var(--text-secondary)]">
          Model
        </label>
        <div className="relative inline-flex min-w-0 items-center">
          <select
            id={modelSelectId}
            aria-label="Dictation model"
            data-testid="voice-stt-model-picker"
            value={model}
            onChange={(event) => {
              setModel(event.target.value);
              saveStoredSttModel(backend.backendId, event.target.value);
            }}
            className="touch-target state-transition min-h-10 max-w-56 appearance-none truncate rounded-xl border border-[var(--border-strong)] bg-[var(--surface-elevated)] py-1.5 pr-8 pl-3 text-base font-medium text-[var(--text-primary)] hover:bg-[var(--surface-subtle)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
          >
            {models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </select>
          <SelectChevron />
        </div>
      </div>
    </Section>
  );
}

function SelectChevron() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      fill="none"
      className="pointer-events-none absolute right-2.5 h-4 w-4 text-[var(--text-secondary)]"
    >
      <path
        d="M4.5 6.5 8 10l3.5-3.5"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function ReadAloudSettingsSection({ backend }: { backend: BackendState }) {
  const modelSelectId = useId();
  const voiceSelectId = useId();
  const cap =
    backend.capabilities.voice_tts && typeof backend.capabilities.voice_tts === "object"
      ? backend.capabilities.voice_tts
      : null;
  const models = cap?.models ?? [];

  const [selection, setSelection] = useState(() =>
    resolveEffectiveTtsSelection(backend.backendId, cap),
  );

  useEffect(() => {
    setSelection(resolveEffectiveTtsSelection(backend.backendId, cap));
  }, [backend.backendId, cap]);

  const activeModel =
    models.find((m) => m.id === selection.model) ??
    models.find((m) => m.id === cap?.default_model) ??
    models[0];
  const voices = activeModel?.voices ?? [];
  const activeVoice =
    voices.find((v) => v.id === selection.voice)?.id ??
    activeModel?.default_voice ??
    voices[0]?.id ??
    "";

  const showModelPicker = models.length > 1;
  const showVoicePicker = voices.length > 1;
  if (!activeModel || (!showModelPicker && !showVoicePicker)) {
    return null;
  }

  const chevron = <SelectChevron />;

  return (
    <Section title="Read Aloud">
      {showModelPicker ? (
        <div className="flex items-center justify-between gap-4 px-4 py-3 text-sm">
          <label htmlFor={modelSelectId} className="shrink-0 text-[var(--text-secondary)]">
            Model
          </label>
          <div className="relative inline-flex items-center">
            <select
              id={modelSelectId}
              aria-label="Read Aloud model"
              data-testid="voice-tts-model-picker"
              value={activeModel.id}
              onChange={(event) => {
                const nextModelId = event.target.value;
                const nextModel = models.find((m) => m.id === nextModelId);
                const nextVoice =
                  nextModel?.voices.find((v) => v.id === activeVoice)?.id ??
                  nextModel?.default_voice ??
                  nextModel?.voices[0]?.id;
                const next = {
                  model: nextModelId,
                  ...(nextVoice ? { voice: nextVoice } : {}),
                };
                setSelection(next);
                saveStoredTtsPreference(backend.backendId, next);
              }}
              className="touch-target state-transition min-h-10 appearance-none rounded-xl border border-[var(--border-strong)] bg-[var(--surface-elevated)] py-1.5 pr-8 pl-3 text-base font-medium text-[var(--text-primary)] hover:bg-[var(--surface-subtle)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
            >
              {models.map((model) => (
                <option
                  key={model.id}
                  value={model.id}
                  data-testid={`voice-tts-model-option-${model.id}`}
                >
                  {model.label}
                </option>
              ))}
            </select>
            {chevron}
          </div>
        </div>
      ) : null}
      {showVoicePicker ? (
        <div className="flex items-center justify-between gap-4 px-4 py-3 text-sm">
          <label htmlFor={voiceSelectId} className="shrink-0 text-[var(--text-secondary)]">
            Voice
          </label>
          <div className="relative inline-flex items-center">
            <select
              id={voiceSelectId}
              aria-label="Read Aloud voice"
              data-testid="voice-tts-voice-picker"
              value={activeVoice}
              onChange={(event) => {
                const next = { model: activeModel.id, voice: event.target.value };
                setSelection(next);
                saveStoredTtsPreference(backend.backendId, next);
              }}
              className="touch-target state-transition min-h-10 appearance-none rounded-xl border border-[var(--border-strong)] bg-[var(--surface-elevated)] py-1.5 pr-8 pl-3 text-base font-medium text-[var(--text-primary)] hover:bg-[var(--surface-subtle)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
            >
              {voices.map((voice) => (
                <option
                  key={voice.id}
                  value={voice.id}
                  data-testid={`voice-tts-voice-option-${voice.id}`}
                >
                  {voice.label}
                </option>
              ))}
            </select>
            {chevron}
          </div>
        </div>
      ) : null}
    </Section>
  );
}

function Section({
  title,
  children,
  className = "",
}: {
  title: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={className}>
      <h2 className="px-4 pb-1.5 text-xs font-medium uppercase tracking-wide text-[var(--text-muted)]">
        {title}
      </h2>
      <div className="divide-y divide-[var(--border-subtle)] overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)]">
        {children}
      </div>
    </section>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-h-11 items-center justify-between gap-4 px-4 py-2 text-sm">
      <span className="text-[var(--text-secondary)]">{label}</span>
      <span className="min-w-0 truncate text-right">{children}</span>
    </div>
  );
}

function NotificationsSection({ backend }: { backend: BackendState }) {
  // Only the home backend may hold a push subscription (`docs/security.md` §6).
  const pushCap =
    backend.isHome &&
    typeof backend.capabilities.push === "object" &&
    backend.capabilities.push !== null
      ? backend.capabilities.push
      : null;

  const [pushState, setPushState] = useState<PushUiState | null>(null);
  const [pushBusy, setPushBusy] = useState(false);
  const [pushError, setPushError] = useState<string | null>(null);

  useEffect(() => {
    if (!pushCap) return;
    let cancelled = false;
    setPushError(null);
    void loadPushUiState(backend.backendId).then((next) => {
      if (!cancelled) setPushState(next);
    });
    return () => {
      cancelled = true;
    };
  }, [backend.backendId, pushCap]);

  const handleTogglePush = useCallback(async () => {
    if (!pushCap || pushBusy) return;
    setPushBusy(true);
    setPushError(null);
    try {
      if (pushState?.subscribed) {
        await disablePushNotifications({
          backendId: backend.backendId,
          origin: backend.origin,
        });
      } else {
        await enablePushNotifications({
          backendId: backend.backendId,
          origin: backend.origin,
          displayName: backend.displayName,
          vapidPublicKey: pushCap.vapid_public_key,
          sealedPreviewsSupported: pushCap.sealed_previews === true,
          previewsEnabled: false,
        });
      }
      setPushState(await loadPushUiState(backend.backendId));
    } catch (err) {
      setPushError(err instanceof Error ? err.message : "Push update failed");
    } finally {
      setPushBusy(false);
    }
  }, [backend.backendId, backend.displayName, backend.origin, pushBusy, pushCap, pushState]);

  const handleTogglePreviews = useCallback(async () => {
    if (!pushCap || pushBusy || !pushState?.subscribed) return;
    setPushBusy(true);
    setPushError(null);
    try {
      await setPushPreviewsEnabled({
        backendId: backend.backendId,
        origin: backend.origin,
        displayName: backend.displayName,
        sealedPreviewsSupported: pushCap.sealed_previews === true,
        enabled: !pushState.previewsEnabled,
      });
      setPushState(await loadPushUiState(backend.backendId));
    } catch (err) {
      setPushError(err instanceof Error ? err.message : "Preview setting failed");
    } finally {
      setPushBusy(false);
    }
  }, [backend.backendId, backend.displayName, backend.origin, pushBusy, pushCap, pushState]);

  if (!pushCap || !pushState) return null;

  return (
    <Section title="Notifications">
      <div data-testid="push-settings" className="divide-y divide-[var(--border-subtle)]">
        {pushState.envStatus === "needs_homescreen" ? (
          <div
            data-testid="push-ios-homescreen"
            className="flex min-h-11 items-center justify-between gap-3 px-4 py-2 text-sm"
          >
            <span className="text-[var(--text-secondary)]">Notifications</span>
            <span className="text-xs text-[var(--text-muted)]">Share → Add to Home Screen</span>
          </div>
        ) : pushState.envStatus === "ready" ? (
          <>
            <div className="flex min-h-11 items-center justify-between gap-4 px-4 py-2 text-sm">
              <span className="text-[var(--text-secondary)]">Notifications</span>
              <Switch
                checked={pushState.subscribed}
                label="Notifications"
                testId="push-toggle"
                disabled={pushBusy}
                onChange={() => {
                  void handleTogglePush();
                }}
              />
            </div>
            {pushState.subscribed ? (
              <div className="flex min-h-11 items-center justify-between gap-4 px-4 py-2 text-sm">
                <span className="text-[var(--text-secondary)]">Message previews</span>
                <Switch
                  checked={pushState.previewsEnabled}
                  label="Message previews"
                  testId="push-previews-toggle"
                  disabled={pushBusy}
                  onChange={() => {
                    void handleTogglePreviews();
                  }}
                />
              </div>
            ) : null}
          </>
        ) : (
          <div className="flex min-h-11 items-center justify-between gap-3 px-4 py-2 text-sm">
            <span className="text-[var(--text-secondary)]">Notifications</span>
            <span className="text-xs text-[var(--text-muted)]">
              {pushState.envStatus === "denied" ? "Blocked" : "Unavailable"}
            </span>
          </div>
        )}
        {pushError ? (
          <p role="alert" className="px-4 py-2 text-xs text-[var(--attention)]">
            {pushError}
          </p>
        ) : null}
      </div>
    </Section>
  );
}

export function SettingsView({
  backend,
  secondaryBackends = [],
  unpairBusy,
  unpairError,
  visualState = "open",
  onAddSecondaryBackend,
  onRemoveSecondaryBackend,
  onRetrySecondaryBackend,
  onOpenUsage,
  covered = false,
  onUnpair,
  onClose,
}: SettingsViewProps) {
  const [theme, setTheme] = useState<ThemePreference>(getStoredTheme);
  const [darkVariant, setDarkVariant] = useState<DarkVariant>(getStoredDarkVariant);
  const [textSize, setTextSize] = useState<TextSizePreference>(getStoredTextSize);
  const [density, setDensity] = useState<DensityPreference>(getStoredDensity);
  const [thinkingVisibility, setThinkingVisibility] = useState<ThinkingVisibilityPreference>(
    getStoredThinkingVisibility,
  );
  const [runTelemetry, setRunTelemetry] = useState<boolean>(getStoredRunTelemetry);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [deviceSubDialogOpen, setDeviceSubDialogOpen] = useState(false);
  const settingsDialogRef = useRef<HTMLDivElement | null>(null);
  const confirmDialogRef = useRef<HTMLDivElement | null>(null);

  useFocusTrap(settingsDialogRef, {
    active: true,
    paused: confirmOpen || deviceSubDialogOpen || covered,
    fallbackFocusSelector: '[data-testid="nav-drawer-button"]',
  });

  useFocusTrap(confirmDialogRef, {
    active: confirmOpen,
  });

  // `Esc` closes the topmost layer only; it never touches an active run.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (deviceSubDialogOpen || covered) return;
      event.preventDefault();
      event.stopPropagation();
      if (confirmOpen) {
        if (!unpairBusy) setConfirmOpen(false);
      } else {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [confirmOpen, covered, deviceSubDialogOpen, unpairBusy, onClose]);

  const swipeHandlers = useMemo(
    () =>
      createInteractiveDragHandlers({
        axis: "x",
        direction: "positive",
        minStartX: getEdgeSwipeGuardPx,
        minFlickDistance: 64,
        ignoreHorizontalTargets: true,
        canStart: () =>
          !confirmOpen && !deviceSubDialogOpen && !window.matchMedia("(min-width: 768px)").matches,
        getMaxDistance: () =>
          settingsDialogRef.current?.getBoundingClientRect().width || window.innerWidth || 390,
        getInitialOffset: () => readElementTransformOffset(settingsDialogRef.current, "x"),
        onDragStart: (offsetPx) => {
          const el = settingsDialogRef.current;
          if (el) {
            el.dataset.dragging = "true";
            el.style.transform = `translate3d(${offsetPx}px, 0, 0)`;
          }
        },
        onDragMove: (offsetPx) => {
          const el = settingsDialogRef.current;
          if (el) {
            el.style.transform = `translate3d(${offsetPx}px, 0, 0)`;
          }
        },
        onDragEnd: (committed) => {
          const el = settingsDialogRef.current;
          if (el) {
            delete el.dataset.dragging;
            el.style.transform = "";
          }
          if (committed) onClose();
        },
      }),
    [confirmOpen, onClose],
  );

  const effectiveVisualState = useEnterTransition(visualState);

  return (
    <div
      ref={settingsDialogRef}
      tabIndex={-1}
      data-region="settings"
      data-state={effectiveVisualState}
      role="dialog"
      aria-modal="true"
      aria-label="Settings"
      {...swipeHandlers}
      className={`settings-panel fixed inset-0 z-40 flex flex-col bg-[var(--surface-grouped)] text-[var(--text-primary)] ${
        effectiveVisualState === "closed" ? "pointer-events-none" : ""
      }`}
      style={{
        paddingTop: "env(safe-area-inset-top)",
        paddingBottom: "env(safe-area-inset-bottom)",
      }}
    >
      <header className="sticky top-0 z-10 shrink-0 border-b border-[var(--border-subtle)] bg-[var(--surface-canvas)]">
        <div className="mx-auto grid h-12 w-full max-w-xl grid-cols-[1fr_auto_1fr] items-center px-2">
          <button
            type="button"
            data-testid="settings-back-button"
            onClick={onClose}
            className="touch-target state-transition flex items-center justify-self-start rounded-xl pr-3 text-sm font-medium text-[var(--accent)] hover:bg-[var(--surface-subtle)]"
          >
            <ChevronLeftIcon size={20} />
            Back
          </button>
          <h1 className="text-base font-semibold">Settings</h1>
          <button
            type="button"
            aria-label="Close settings"
            onClick={onClose}
            className="touch-target state-transition hidden items-center justify-center justify-self-end rounded-xl text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] md:flex"
          >
            <CloseIcon />
          </button>
        </div>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        <div className="mx-auto flex w-full max-w-xl flex-col gap-6 px-4 py-6">
          <Section title="Appearance">
            <div className="p-2">
              <div
                role="radiogroup"
                aria-label="Theme"
                data-testid="theme-selector"
                className="grid grid-cols-3 gap-1 rounded-xl bg-[var(--surface-subtle)] p-1"
              >
                {THEME_OPTIONS.map((option) => {
                  const selected = theme === option.value;
                  return (
                    // biome-ignore lint/a11y/useSemanticElements: segmented control styled as buttons
                    <button
                      key={option.value}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      data-theme-option={option.value}
                      onClick={(event) => {
                        if (option.value === theme) return;
                        transitionThemeChange(() => {
                          setTheme(option.value);
                          setThemePreference(option.value);
                        }, getTapOrigin(event));
                      }}
                      className={`touch-target state-transition rounded-lg text-sm font-medium ${
                        selected
                          ? "bg-[var(--surface-canvas)] text-[var(--text-primary)] shadow-sm"
                          : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      {option.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="flex min-h-11 items-center justify-between gap-4 px-4 py-2 text-sm">
              <span className="text-[var(--text-secondary)]">Warm dark</span>
              <Switch
                checked={darkVariant === "warm"}
                label="Warm dark"
                testId="warm-dark-toggle"
                onChange={(event) => {
                  const next: DarkVariant = darkVariant === "warm" ? "default" : "warm";
                  transitionThemeChange(() => {
                    setDarkVariant(next);
                    setDarkVariantPreference(next);
                  }, getTapOrigin(event));
                }}
              />
            </div>

            <div className="flex min-h-11 items-center justify-between gap-4 px-4 py-2 text-sm">
              <span className="shrink-0 text-[var(--text-secondary)]">Text size</span>
              <div
                role="radiogroup"
                aria-label="Text size"
                data-testid="text-size-selector"
                className="grid grid-cols-3 gap-0.5 rounded-xl bg-[var(--surface-subtle)] p-0.5"
              >
                {TEXT_SIZE_OPTIONS.map((option) => {
                  const selected = textSize === option.value;
                  return (
                    // biome-ignore lint/a11y/useSemanticElements: segmented control styled as buttons
                    <button
                      key={option.value}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      data-text-size-option={option.value}
                      onClick={() => {
                        setTextSize(option.value);
                        setTextSizePreference(option.value);
                      }}
                      className={`state-transition min-h-9 rounded-lg px-2.5 text-xs font-medium ${
                        selected
                          ? "bg-[var(--surface-canvas)] text-[var(--text-primary)] shadow-sm"
                          : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      {option.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="flex min-h-11 items-center justify-between gap-4 px-4 py-2 text-sm">
              <span className="shrink-0 text-[var(--text-secondary)]">Density</span>
              <div
                role="radiogroup"
                aria-label="Density"
                data-testid="density-selector"
                className="grid grid-cols-2 gap-0.5 rounded-xl bg-[var(--surface-subtle)] p-0.5"
              >
                {DENSITY_OPTIONS.map((option) => {
                  const selected = density === option.value;
                  return (
                    // biome-ignore lint/a11y/useSemanticElements: segmented control styled as buttons
                    <button
                      key={option.value}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      data-density-option={option.value}
                      onClick={() => {
                        setDensity(option.value);
                        setDensityPreference(option.value);
                      }}
                      className={`state-transition min-h-9 rounded-lg px-2.5 text-xs font-medium ${
                        selected
                          ? "bg-[var(--surface-canvas)] text-[var(--text-primary)] shadow-sm"
                          : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      {option.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="flex min-h-11 items-center justify-between gap-4 px-4 py-2 text-sm">
              <span className="shrink-0 text-[var(--text-secondary)]">Thinking</span>
              <div
                role="radiogroup"
                aria-label="Thinking"
                data-testid="thinking-visibility-selector"
                className="grid grid-cols-3 gap-0.5 rounded-xl bg-[var(--surface-subtle)] p-0.5"
              >
                {THINKING_VISIBILITY_OPTIONS.map((option) => {
                  const selected = thinkingVisibility === option.value;
                  return (
                    // biome-ignore lint/a11y/useSemanticElements: segmented control styled as buttons
                    <button
                      key={option.value}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      data-thinking-visibility-option={option.value}
                      onClick={() => {
                        setThinkingVisibility(option.value);
                        setThinkingVisibilityPreference(option.value);
                      }}
                      className={`state-transition min-h-9 rounded-lg px-2.5 text-xs font-medium ${
                        selected
                          ? "bg-[var(--surface-canvas)] text-[var(--text-primary)] shadow-sm"
                          : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      {option.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="flex min-h-11 items-center justify-between gap-4 px-4 py-2 text-sm">
              <span className="shrink-0 text-[var(--text-secondary)]">Run telemetry</span>
              <div
                role="radiogroup"
                aria-label="Run telemetry"
                data-testid="run-telemetry-selector"
                className="grid grid-cols-2 gap-0.5 rounded-xl bg-[var(--surface-subtle)] p-0.5"
              >
                {(
                  [
                    { value: true, label: "Show", id: "on" },
                    { value: false, label: "Hide", id: "off" },
                  ] as const
                ).map((option) => {
                  const selected = runTelemetry === option.value;
                  return (
                    // biome-ignore lint/a11y/useSemanticElements: segmented control styled as buttons
                    <button
                      key={option.id}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      data-run-telemetry-option={option.id}
                      onClick={() => {
                        setRunTelemetry(option.value);
                        setRunTelemetryPreference(option.value);
                      }}
                      className={`state-transition min-h-9 rounded-lg px-2.5 text-xs font-medium ${
                        selected
                          ? "bg-[var(--surface-canvas)] text-[var(--text-primary)] shadow-sm"
                          : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      {option.label}
                    </button>
                  );
                })}
              </div>
            </div>
          </Section>

          <DictationSettingsSection backend={backend} />
          <ReadAloudSettingsSection backend={backend} />

          <LiveVoiceSettingsSection backend={backend} />

          <NotificationsSection backend={backend} />

          <DeviceManagementSection backend={backend} onSubDialogChange={setDeviceSubDialogOpen} />

          {onOpenUsage ? (
            <Section title="Usage">
              <button
                type="button"
                data-testid="settings-open-usage"
                onClick={onOpenUsage}
                className="state-transition flex min-h-11 w-full items-center justify-between gap-4 px-4 py-2 text-left text-sm hover:bg-[var(--surface-subtle)]"
              >
                <span className="text-[var(--text-primary)]">Spend and tokens</span>
                <ChevronRightIcon size={16} className="text-[var(--text-muted)]" />
              </button>
            </Section>
          ) : null}

          <Section title="Connection">
            <Row label="Home backend">{backend.displayName}</Row>
            <Row label="Backend ID">
              <span className="font-mono text-xs">{backend.backendId}</span>
            </Row>
            <Row label="Status">
              <span data-testid="settings-connection-status">
                {CONNECTION_LABEL[backend.connectionState]}
              </span>
            </Row>
            {backend.deviceId ? (
              <Row label="Device ID">
                <span className="font-mono text-xs">{backend.deviceId}</span>
              </Row>
            ) : null}
            <Row label="Scopes">
              <span className="font-mono text-xs">{backend.scopes.join(", ")}</span>
            </Row>
            {onAddSecondaryBackend && onRemoveSecondaryBackend && onRetrySecondaryBackend ? (
              <SecondaryBackendsSection
                secondaryBackends={secondaryBackends}
                onAddSecondaryBackend={onAddSecondaryBackend}
                onRemoveSecondaryBackend={onRemoveSecondaryBackend}
                onRetrySecondaryBackend={onRetrySecondaryBackend}
              />
            ) : null}
          </Section>

          <Section title="Shortcuts" className="hidden md:block">
            {getShortcuts().map(([label, keys]) => (
              <Row key={label} label={label}>
                <kbd className="font-mono text-xs">{keys}</kbd>
              </Row>
            ))}
          </Section>

          <Section title="About">
            <Row label="Client">
              <span data-testid="settings-client-version" className="font-mono text-xs">
                {CLIENT_VERSION}
              </span>
            </Row>
            {backend.version ? (
              <Row label="Backend">
                <span data-testid="settings-backend-version" className="font-mono text-xs">
                  {backend.version}
                </span>
              </Row>
            ) : null}
          </Section>

          <Section title="Danger Zone">
            <div className="p-2">
              <button
                type="button"
                data-testid="unpair-device-button"
                disabled={unpairBusy}
                onClick={() => setConfirmOpen(true)}
                className="touch-target state-transition w-full rounded-xl px-3 text-left text-sm font-medium text-[var(--attention)] hover:bg-[var(--attention-subtle)] disabled:opacity-50"
              >
                Unpair device…
              </button>
            </div>
          </Section>
          {unpairError && !confirmOpen ? (
            <p role="alert" className="px-4 text-sm text-[var(--attention)]">
              {unpairError}
            </p>
          ) : null}
        </div>
      </div>

      {confirmOpen ? (
        <div
          ref={confirmDialogRef}
          tabIndex={-1}
          data-testid="unpair-confirm-dialog"
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="unpair-confirm-title"
          className="fixed inset-0 z-50 flex items-center justify-center px-4"
        >
          <div className="fixed inset-0 bg-black/45" aria-hidden="true" />
          <div className="relative w-full max-w-sm rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-5 shadow-lg">
            <h2 id="unpair-confirm-title" className="text-lg font-semibold">
              Unpair this device?
            </h2>
            <p className="mt-2 text-sm text-[var(--text-secondary)]">
              {backend.displayName} will revoke this device and local data will be cleared.
            </p>
            {unpairError ? (
              <p role="alert" className="mt-3 text-sm text-[var(--attention)]">
                {unpairError}
              </p>
            ) : null}
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                disabled={unpairBusy}
                onClick={() => setConfirmOpen(false)}
                className="touch-target state-transition rounded-xl border border-[var(--border-strong)] bg-[var(--surface-elevated)] px-4 text-sm font-medium hover:bg-[var(--surface-subtle)] disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                data-testid="unpair-confirm-button"
                disabled={unpairBusy}
                onClick={onUnpair}
                className="touch-target state-transition rounded-xl bg-[var(--attention)] px-4 text-sm font-medium text-white hover:opacity-90 disabled:opacity-50"
              >
                {unpairBusy ? "Unpairing…" : "Unpair"}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
