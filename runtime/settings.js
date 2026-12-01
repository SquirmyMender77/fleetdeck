// Fleetdeck runtime — BYOK profile storage.
// The profile (provider URL, model, key) lives in origin-scoped localStorage
// and is attached only to model requests sent to the selected router. The
// user can edit it and delete it. Nothing here ever sends the key anywhere
// except the selected router.

import { PROVIDER_PRESETS } from "./llm.js";
import { DEFAULT_WEBLLM_MODEL } from "./webllm.js";

const STORAGE_KEY = "fleetdeck-llm-profile-v1";

export const DEFAULT_PROFILE = {
  providerId: "webllm",
  providerUrl: "",
  model: DEFAULT_WEBLLM_MODEL,
  apiKey: "",
};

export function loadProfile() {
  try {
    if (typeof localStorage === "undefined") return { ...DEFAULT_PROFILE };
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_PROFILE };
    const p = JSON.parse(raw);
    return { ...DEFAULT_PROFILE, ...p };
  } catch (_) {
    return { ...DEFAULT_PROFILE };
  }
}

export function saveProfile(profile) {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(profile));
    }
  } catch (_) { /* storage unavailable; the profile just won't persist */ }
}

export function clearProfile() {
  try {
    if (typeof localStorage !== "undefined") localStorage.removeItem(STORAGE_KEY);
  } catch (_) { /* ignore */ }
  return { ...DEFAULT_PROFILE };
}

export function applyPreset(profile, presetId) {
  const preset = PROVIDER_PRESETS.find((p) => p.id === presetId);
  if (!preset) return profile;
  return { ...profile, providerId: preset.id, providerUrl: preset.baseUrl, model: preset.model };
}

export function profileSummary(profile) {
  const preset = PROVIDER_PRESETS.find((p) => p.id === profile.providerId);
  const label = preset ? preset.label : "Custom";
  if (profile.providerId === "webllm") {
    return `${label} · ${profile.model || "(no model)"} · no key needed — runs in this browser`;
  }
  const keyState = profile.apiKey ? "key saved" : "no key";
  return `${label} · ${profile.model || "(no model)"} · ${keyState}`;
}
