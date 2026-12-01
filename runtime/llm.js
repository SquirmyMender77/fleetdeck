// Fleetdeck runtime — OpenAI-compatible chat completions client.
// The browser calls the provider directly (BYOK). The key is attached only to
// model requests sent to the selected router. It never goes in a URL, a
// manifest, a prompt, an action argument, a trace, or a peer-site request.
//
// The WebLLM (in-browser) preset's model is the single source of truth in
// webllm.js — it must stay a tool-calling model, or the crew cannot answer
// from real tool data. See the note at the top of webllm.js.

import { DEFAULT_WEBLLM_MODEL } from "./webllm.js";

export const PROVIDER_PRESETS = [
  { id: "webllm", label: "In-browser (WebLLM — no key needed)", baseUrl: "", model: DEFAULT_WEBLLM_MODEL },
  { id: "openrouter", label: "OpenRouter (free model)", baseUrl: "https://openrouter.ai/api/v1", model: "google/gemma-4-31b-it:free" },
  { id: "otari", label: "Otari", baseUrl: "https://api.otari.ai/api/v1", model: "alibaba/qwen3.8-flash" },
  { id: "openai", label: "OpenAI", baseUrl: "https://api.openai.com/v1", model: "gpt-4.1-mini" },
  { id: "ollama", label: "Ollama (local)", baseUrl: "http://127.0.0.1:11434/v1", model: "qwen3:8b" },
  { id: "custom", label: "Custom OpenAI-compatible", baseUrl: "", model: "" },
];

export function presetById(id) {
  return PROVIDER_PRESETS.find((p) => p.id === id) || null;
}

// One chat completion round. `tools` is an OpenAI-style tools array (or []).
// Returns the assistant message: {content, tool_calls}. Throws a clear Error
// on HTTP failure, network failure, or a malformed response.
export async function chatCompletion({ baseUrl, apiKey, model, messages, tools, fetchFn }) {
  const f = fetchFn || fetch;
  const url = String(baseUrl || "").replace(/\/+$/, "") + "/chat/completions";
  if (!apiKey) throw new Error("No API key set. Open AI model settings and add a key, or connect a provider.");
  if (!model) throw new Error("No model set. Open AI model settings and pick a model.");
  let res;
  try {
    res = await f(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        messages,
        tools: tools && tools.length ? tools : undefined,
        tool_choice: tools && tools.length ? "auto" : undefined,
        stream: false,
      }),
    });
  } catch (e) {
    throw new Error(`Could not reach the model provider at ${url}. (${e.message}) Check the provider URL and that the provider allows browser calls (CORS).`);
  }
  let data = null;
  try { data = await res.json(); } catch (_) { /* fall through to the error below */ }
  if (!res.ok) {
    const detail = (data && (data.error?.message || data.error || data.message)) || res.statusText;
    throw new Error(`LLM HTTP ${res.status}: ${detail}`);
  }
  const msg = data && data.choices && data.choices[0] && data.choices[0].message;
  if (!msg) throw new Error("The model provider returned a response without a message.");
  return { content: msg.content || "", tool_calls: msg.tool_calls || [] };
}

// Optional model check: GET {baseUrl}/models. Returns the list of model ids,
// or null when the list cannot be read (no check is then applied).
export async function listModels({ baseUrl, apiKey, fetchFn }) {
  const f = fetchFn || fetch;
  const url = String(baseUrl || "").replace(/\/+$/, "") + "/models";
  try {
    const res = await f(url, { headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {} });
    if (!res.ok) return null;
    const data = await res.json();
    const list = (data && data.data) || [];
    return list.map((m) => m.id).filter(Boolean);
  } catch (_) {
    return null;
  }
}
