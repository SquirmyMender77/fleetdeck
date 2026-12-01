// Fleetdeck runtime — WebLLM in-browser inference adapter.
// Same chatCompletion interface as llm.js (messages + OpenAI-style tools in,
// {content, tool_calls} out), backed by MLC WebLLM running on the visitor's
// GPU via WebGPU. No key, no server, no data leaves the browser: the model
// weights download once from Hugging Face (~5 GB for the default model) and
// are cached by the browser; the model itself runs locally.
//
// The models offered here MUST support function calling: the crew answers
// from real tool data (fleet state, incidents, runbooks), so a model that
// cannot emit tool calls cannot do the demo at all. WebLLM 0.2.89 only
// supports tools on the Hermes family — the small Qwen2.5 1.5B/3B models do
// not, and the engine rejects them with "not supported for
// ChatCompletionRequest.tools". That is why the default is an 8B Hermes
// model, not the lighter Qwen. If WebLLM gains a small tool-calling model,
// it can be added to WEBLLM_MODELS and the fallback below will stop being
// needed for it.
//
// The WebLLM library is loaded from the jsDelivr CDN (pinned
// @mlc-ai/web-llm 0.2.89, Apache 2.0), NOT vendored: the bundled library is
// ~6.8 MB and the GitHub connector's push_files call rejects it with HTTP
// 413, so a vendored copy cannot reach the live Pages site (it 404s there
// and the no-key default silently cannot load). The CDN bundle is the same
// lib/index.js, bundled as ESM by jsDelivr, and it is fetched lazily — only
// when the WebLLM provider is actually used — so the deck renders fast on
// first load. A local vendor/web-llm/index.js copy may still exist in the
// workspace for offline reference, but the live site does not depend on it
// and it must NOT be included in a connector snapshot push.
//
// This module never touches window/navigator at import time, so Node tests
// can import it with an injected engine factory (see __setEngineFactory).

export const WEBLLM_MODELS = [
  { id: "Hermes-3-Llama-3.1-8B-q4f16_1-MLC", label: "Hermes-3 8B (default, ~5 GB download)", vramMB: 4876 },
  { id: "Hermes-2-Pro-Mistral-7B-q4f16_1-MLC", label: "Hermes-2-Pro Mistral 7B (lighter, ~4 GB download)", vramMB: 4033 },
];

export const DEFAULT_WEBLLM_MODEL = "Hermes-3-Llama-3.1-8B-q4f16_1-MLC";

export function webllmModelById(id) {
  return WEBLLM_MODELS.find((m) => m.id === id) || null;
}

// True when this browser can run WebGPU (Chrome/Edge/Safari 26+; Firefox
// with WebGPU enabled). Checked at call time, never at import time.
export function webgpuAvailable() {
  try {
    return typeof navigator !== "undefined" && !!navigator.gpu;
  } catch (_) {
    return false;
  }
}

// Load-progress subscribers: fn({progress 0..1, text}) — fired while the
// model downloads / loads. app.js wires these to the status line.
const progressHandlers = new Set();
export function onWebLLMProgress(fn) {
  progressHandlers.add(fn);
  return () => progressHandlers.delete(fn);
}
function reportProgress(report) {
  for (const fn of progressHandlers) {
    try { fn(report); } catch (_) { /* a broken handler must not break loading */ }
  }
}

// Engine factory, injectable for tests. The real one dynamically imports the
// CDN library and creates the engine with a progress callback.
let engineFactory = null;
export function __setEngineFactoryForTests(fn) { engineFactory = fn; }
export function __resetEngineForTests() {
  engineFactory = null;
  enginePromise = null;
  loadedModelId = null;
}

// The WebLLM library, pinned to the version the models were verified
// against. Loaded from the jsDelivr CDN — see the header note for why it
// is not vendored. Exported for tests and for the live smoke check.
export const WEBLLM_CDN_URL = "https://cdn.jsdelivr.net/npm/@mlc-ai/web-llm@0.2.89/+esm";

async function defaultEngineFactory(modelId) {
  const webllm = await import(WEBLLM_CDN_URL);
  return webllm.CreateMLCEngine(modelId, {
    initProgressCallback: (r) => reportProgress({ progress: r.progress, text: r.text }),
  });
}

let enginePromise = null;
let loadedModelId = null;

// Load (or return the already-loaded) engine for modelId. Loading is
// lazy and shared: concurrent callers get the same promise. Switching
// models unloads the current engine first.
export async function ensureWebLLMModel(modelId) {
  const id = webllmModelById(modelId) ? modelId : DEFAULT_WEBLLM_MODEL;
  // An injected test factory stands in for a working browser, so the WebGPU
  // check is skipped in that case; real usage always requires WebGPU.
  if (!engineFactory && !webgpuAvailable()) {
    throw new Error(
      "This browser does not support WebGPU, which the in-browser model needs. " +
      "Use Chrome or Edge, or pick OpenRouter (free key) or Ollama in AI model settings."
    );
  }
  if (enginePromise && loadedModelId === id) return enginePromise;
  if (enginePromise) {
    const old = await enginePromise.catch(() => null);
    if (old) { try { await old.unload(); } catch (_) { /* ignore unload errors */ } }
    enginePromise = null;
  }
  loadedModelId = id;
  reportProgress({ progress: 0, text: `Loading in-browser model ${id}…` });
  const factory = engineFactory || defaultEngineFactory;
  enginePromise = (async () => {
    try {
      const engine = await factory(id);
      reportProgress({ progress: 1, text: `In-browser model ${id} ready.` });
      return engine;
    } catch (e) {
      enginePromise = null;
      loadedModelId = null;
      throw new Error(`Could not load the in-browser model (${e.message}). Check the connection, or pick OpenRouter (free key) or Ollama in AI model settings.`);
    }
  })();
  return enginePromise;
}

// One chat completion round through the in-browser model. Signature matches
// llm.js chatCompletion ({baseUrl, apiKey, model, messages, tools}) so the
// engine can call either interchangeably; baseUrl/apiKey are ignored here.
// Tool calls are normalized to the engine's shape: {id, type, function:
// {name, arguments: string}}.
export async function webllmChatCompletion({ model, messages, tools }) {
  const engine = await ensureWebLLMModel(model || DEFAULT_WEBLLM_MODEL);
  const withTools = tools && tools.length ? tools : undefined;
  let res;
  try {
    res = await engine.chat.completions.create({
      messages,
      tools: withTools,
      stream: false,
    });
  } catch (e) {
    // Safety net: a model that does not support function calling rejects the
    // tools outright. Retry without them so the visitor still gets an
    // answer (it will be ungrounded — no tool data — but it is better than
    // a hard error). The default model supports tools, so this path should
    // not trigger for it; it exists for a future small model that does not.
    if (withTools && /not supported for.*tools|function calling/i.test(e.message || "")) {
      try {
        res = await engine.chat.completions.create({ messages, stream: false });
      } catch (e2) {
        throw new Error(`The in-browser model failed to answer (${e2.message}).`);
      }
    } else {
      throw new Error(`The in-browser model failed to answer (${e.message}).`);
    }
  }
  const msg = res && res.choices && res.choices[0] && res.choices[0].message;
  if (!msg) throw new Error("The in-browser model returned a response without a message.");
  const tool_calls = (msg.tool_calls || []).map((c, i) => {
    const fn = (c && c.function) || {};
    let args = fn.arguments;
    if (args !== undefined && typeof args !== "string") {
      try { args = JSON.stringify(args); } catch (_) { args = "{}"; }
    }
    return {
      id: (c && c.id) || `webllm-call-${i}`,
      type: "function",
      function: { name: fn.name || "", arguments: args === undefined ? "{}" : args },
    };
  });
  return { content: msg.content || "", tool_calls };
}
