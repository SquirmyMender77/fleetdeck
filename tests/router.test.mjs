// Fleetdeck tests — inference router, default profile, and manifest default.
// Verifies the WebLLM (in-browser, no-key) path is the default and that the
// BYOK paths still need a key.
// Run: node --test tests/router.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { chatFnForProfile, needsApiKey, isWebLLMProfile } from "../runtime/router.js";
import { chatCompletion, PROVIDER_PRESETS } from "../runtime/llm.js";
import { webllmChatCompletion, DEFAULT_WEBLLM_MODEL } from "../runtime/webllm.js";
import { DEFAULT_PROFILE, loadProfile, applyPreset, profileSummary } from "../runtime/settings.js";

const dir = dirname(fileURLToPath(import.meta.url));
const siteDir = join(dir, "..");

test("router picks the WebLLM chat function for the webllm profile", () => {
  assert.equal(chatFnForProfile({ providerId: "webllm" }), webllmChatCompletion);
  assert.equal(chatFnForProfile({ providerId: "openrouter" }), chatCompletion);
  assert.equal(chatFnForProfile({ providerId: "ollama" }), chatCompletion);
  assert.equal(chatFnForProfile(null), chatCompletion);
  assert.equal(chatFnForProfile({}), chatCompletion);
});

test("only the WebLLM provider skips the API key", () => {
  assert.equal(needsApiKey({ providerId: "webllm" }), false);
  assert.equal(needsApiKey({ providerId: "openrouter" }), true);
  assert.equal(needsApiKey({ providerId: "otari" }), true);
  assert.equal(needsApiKey({ providerId: "ollama" }), true);
  assert.equal(needsApiKey({ providerId: "custom" }), true);
  assert.equal(needsApiKey(null), true);
  assert.equal(isWebLLMProfile({ providerId: "webllm" }), true);
  assert.equal(isWebLLMProfile({ providerId: "openrouter" }), false);
});

test("the default profile is the in-browser WebLLM model, no key", () => {
  assert.equal(DEFAULT_PROFILE.providerId, "webllm");
  assert.equal(DEFAULT_PROFILE.model, DEFAULT_WEBLLM_MODEL);
  assert.equal(DEFAULT_PROFILE.apiKey, "");
  assert.equal(DEFAULT_PROFILE.providerUrl, "");
  // A fresh visitor (no stored profile) gets the WebLLM default.
  assert.equal(loadProfile().providerId, "webllm");
  assert.match(profileSummary(DEFAULT_PROFILE), /no key needed/);
});

test("applyPreset switches to and from the WebLLM provider cleanly", () => {
  const toWeb = applyPreset({ providerId: "openrouter", providerUrl: "https://openrouter.ai/api/v1", model: "x", apiKey: "k" }, "webllm");
  assert.equal(toWeb.providerId, "webllm");
  assert.equal(toWeb.model, DEFAULT_WEBLLM_MODEL);
  assert.equal(toWeb.providerUrl, "");
  const toOllama = applyPreset(toWeb, "ollama");
  assert.equal(toOllama.providerId, "ollama");
  assert.equal(toOllama.providerUrl, "http://127.0.0.1:11434/v1");
  assert.equal(toOllama.model, "qwen3:8b");
});

test("WebLLM is the first provider preset and BYOK presets are unchanged", () => {
  assert.equal(PROVIDER_PRESETS[0].id, "webllm");
  assert.equal(PROVIDER_PRESETS[0].model, DEFAULT_WEBLLM_MODEL);
  const byId = new Map(PROVIDER_PRESETS.map((p) => [p.id, p]));
  assert.equal(byId.get("openrouter").model, "google/gemma-4-31b-it:free");
  assert.equal(byId.get("ollama").baseUrl, "http://127.0.0.1:11434/v1");
  assert.equal(byId.get("openai").model, "gpt-4.1-mini");
});

test("the manifest publishes WebLLM as the default router", () => {
  const manifest = JSON.parse(readFileSync(join(siteDir, "agent-manifest.json"), "utf8"));
  assert.equal(manifest.llm_router.default, "webllm");
  assert.equal(manifest.llm_router.webllm_model, DEFAULT_WEBLLM_MODEL);
  // The hosted BYOK router is still a valid HTTPS URL (existing conformance).
  assert.ok(manifest.llm_router.base_url.startsWith("https://"));
});
