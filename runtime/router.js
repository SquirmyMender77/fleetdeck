// Fleetdeck runtime — inference router.
// Picks the chat function for a profile and answers whether a profile needs
// an API key. The WebLLM (in-browser) provider needs no key; every other
// provider is BYOK and needs one. The engine calls the returned function
// with the same {baseUrl, apiKey, model, messages, tools} shape either way.

import { chatCompletion } from "./llm.js";
import { webllmChatCompletion } from "./webllm.js";

export function isWebLLMProfile(profile) {
  return !!(profile && profile.providerId === "webllm");
}

export function needsApiKey(profile) {
  return !isWebLLMProfile(profile);
}

export function chatFnForProfile(profile) {
  return isWebLLMProfile(profile) ? webllmChatCompletion : chatCompletion;
}
