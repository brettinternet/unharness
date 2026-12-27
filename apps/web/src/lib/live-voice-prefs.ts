import type { LiveVoiceCapability, LiveVoiceTransport } from "@unharness/protocol";

const LIVE_VOICE_LEGACY_VOICE_PREFIX = "unharness:live-voice-voice:";
const LIVE_VOICE_PREF_PREFIX = "unharness:live-voice:";

export interface LiveVoicePreference {
  model?: string;
  voice?: string;
}

export interface ResolvedLiveVoiceSelection {
  model?: string;
  voice?: string;
  transports: readonly LiveVoiceTransport[];
}

export function readStoredLiveVoicePreference(backendId: string): LiveVoicePreference {
  try {
    const raw = localStorage.getItem(`${LIVE_VOICE_PREF_PREFIX}${backendId}`);
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const rec = parsed as Record<string, unknown>;
        return {
          ...(typeof rec.model === "string" && rec.model.length > 0 ? { model: rec.model } : {}),
          ...(typeof rec.voice === "string" && rec.voice.length > 0 ? { voice: rec.voice } : {}),
        };
      }
    }
    const legacyVoice = localStorage.getItem(`${LIVE_VOICE_LEGACY_VOICE_PREFIX}${backendId}`);
    if (legacyVoice && legacyVoice.length > 0) {
      return { voice: legacyVoice };
    }
  } catch {
    // Ignore storage access errors.
  }
  return {};
}

export function saveLiveVoicePreference(backendId: string, pref: LiveVoicePreference): void {
  try {
    localStorage.setItem(`${LIVE_VOICE_PREF_PREFIX}${backendId}`, JSON.stringify(pref));
    if (pref.voice) {
      localStorage.setItem(`${LIVE_VOICE_LEGACY_VOICE_PREFIX}${backendId}`, pref.voice);
    } else {
      localStorage.removeItem(`${LIVE_VOICE_LEGACY_VOICE_PREFIX}${backendId}`);
    }
  } catch {
    // Ignore storage access errors.
  }
}

export function resolveEffectiveLiveVoiceSelection(
  backendId: string,
  capability: LiveVoiceCapability | null | undefined,
): ResolvedLiveVoiceSelection {
  if (!capability) {
    return { transports: [] };
  }
  const stored = readStoredLiveVoicePreference(backendId);
  const models = capability.models;
  if (!models || models.length === 0) {
    const voices = capability.voices;
    const voice =
      (stored.voice && (!voices || voices.length === 0 || voices.some((v) => v.id === stored.voice))
        ? stored.voice
        : undefined) ??
      capability.default_voice ??
      voices?.[0]?.id;
    return {
      ...(voice ? { voice } : {}),
      transports: capability.transports,
    };
  }

  const selectedModel =
    models.find((m) => m.id === stored.model) ??
    models.find((m) => m.id === capability.default_model) ??
    models[0];
  if (!selectedModel) {
    return { transports: capability.transports };
  }

  const voices = selectedModel.voices;
  const selectedVoice =
    voices.length === 0
      ? undefined
      : (voices.find((v) => v.id === stored.voice)?.id ??
        (selectedModel.id === capability.default_model && capability.default_voice
          ? voices.find((v) => v.id === capability.default_voice)?.id
          : undefined) ??
        voices.find((v) => v.id === selectedModel.default_voice)?.id ??
        voices[0]?.id);

  return {
    model: selectedModel.id,
    ...(selectedVoice ? { voice: selectedVoice } : {}),
    transports:
      selectedModel.transports && selectedModel.transports.length > 0
        ? selectedModel.transports
        : capability.transports,
  };
}
