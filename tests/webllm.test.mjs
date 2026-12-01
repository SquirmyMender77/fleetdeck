// Fleetdeck tests — WebLLM in-browser inference adapter.
// Uses an injected mock engine factory, so no WebGPU or model download is
// needed. The real engine path (dynamic import of the CDN library) is
// verified live in a browser, not here.
// Run: node --test tests/webllm.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  WEBLLM_MODELS,
  WEBLLM_CDN_URL,
  DEFAULT_WEBLLM_MODEL,
  webllmModelById,
  webgpuAvailable,
  ensureWebLLMModel,
  webllmChatCompletion,
  onWebLLMProgress,
  __setEngineFactoryForTests,
  __resetEngineForTests,
} from "../runtime/webllm.js";

function mockEngine(answer) {
  const calls = [];
  const engine = {
    calls,
    unloaded: 0,
    chat: {
      completions: {
        create: async (req) => {
          calls.push(req);
          return typeof answer === "function" ? answer(req) : answer;
        },
      },
    },
    unload: async () => { engine.unloaded += 1; },
  };
  return engine;
}

const textAnswer = (content) => ({
  choices: [{ message: { content, tool_calls: [] }, finish_reason: "stop" }],
});
const toolAnswer = (tool_calls) => ({
  choices: [{ message: { content: "", tool_calls }, finish_reason: "tool_calls" }],
});

test("default model is Hermes-3 8B and is listed with the Mistral 7B option", () => {
  assert.equal(DEFAULT_WEBLLM_MODEL, "Hermes-3-Llama-3.1-8B-q4f16_1-MLC");
  assert.equal(webllmModelById(DEFAULT_WEBLLM_MODEL).vramMB, 4876);
  assert.equal(webllmModelById("Hermes-2-Pro-Mistral-7B-q4f16_1-MLC").vramMB, 4033);
  assert.equal(webllmModelById("nope"), null);
  assert.equal(WEBLLM_MODELS.length, 2);
});

test("the WebLLM library loads from the pinned CDN, not a vendored copy", async () => {
  // The vendored bundle (~6.8 MB) cannot reach GitHub Pages through the
  // connector (HTTP 413), so the live site would 404 on it and the no-key
  // default could not load. The CDN is the only load path.
  assert.equal(WEBLLM_CDN_URL, "https://cdn.jsdelivr.net/npm/@mlc-ai/web-llm@0.2.89/+esm");
  const src = await readFile(new URL("../runtime/webllm.js", import.meta.url), "utf8");
  assert.ok(!src.includes("../vendor/web-llm/index.js"), "must not import the vendored bundle");
  assert.ok(src.includes("WEBLLM_CDN_URL"), "the factory must use the CDN constant");
});

test("ensureWebLLMModel without a factory refuses without WebGPU", async () => {
  __resetEngineForTests();
  await assert.rejects(() => ensureWebLLMModel(DEFAULT_WEBLLM_MODEL), /WebGPU/);
});

test("webllmChatCompletion returns content and normalized tool calls", async () => {
  __resetEngineForTests();
  const engine = mockEngine(toolAnswer([
    { id: "call-1", type: "function", function: { name: "website_get_fleet_state", arguments: "{}" } },
    // Object arguments and a missing id are normalized to the engine's shape.
    { type: "function", function: { name: "website_get_service_status", arguments: { service: "prowlarr" } } },
  ]));
  let created = 0;
  __setEngineFactoryForTests(async () => { created += 1; return engine; });
  const out = await webllmChatCompletion({
    model: DEFAULT_WEBLLM_MODEL,
    messages: [{ role: "user", content: "How is the fleet?" }],
    tools: [{ type: "function", function: { name: "website_get_fleet_state", parameters: { type: "object", properties: {} } } }],
  });
  assert.equal(out.content, "");
  assert.equal(out.tool_calls.length, 2);
  assert.equal(out.tool_calls[0].id, "call-1");
  assert.equal(out.tool_calls[0].function.name, "website_get_fleet_state");
  assert.equal(out.tool_calls[0].function.arguments, "{}");
  assert.equal(out.tool_calls[1].function.arguments, JSON.stringify({ service: "prowlarr" }));
  assert.match(out.tool_calls[1].id, /^webllm-call-/);
  // The engine was created once and the request carried the tools through.
  assert.equal(created, 1);
  assert.equal(engine.calls[0].tools.length, 1);
  assert.equal(engine.calls[0].stream, false);
  __resetEngineForTests();
});

test("webllmChatCompletion reuses the loaded engine across calls", async () => {
  __resetEngineForTests();
  const engine = mockEngine(textAnswer("The fleet is healthy."));
  let created = 0;
  __setEngineFactoryForTests(async () => { created += 1; return engine; });
  const a = await webllmChatCompletion({ model: DEFAULT_WEBLLM_MODEL, messages: [{ role: "user", content: "Hi" }], tools: [] });
  const b = await webllmChatCompletion({ model: DEFAULT_WEBLLM_MODEL, messages: [{ role: "user", content: "Hi again" }], tools: [] });
  assert.equal(a.content, "The fleet is healthy.");
  assert.equal(b.content, "The fleet is healthy.");
  assert.equal(created, 1, "the engine must be created once and reused");
  assert.equal(engine.calls.length, 2);
  __resetEngineForTests();
});

test("switching models unloads the old engine and loads the new one", async () => {
  __resetEngineForTests();
  const engines = {};
  __setEngineFactoryForTests(async (id) => {
    engines[id] = mockEngine(textAnswer(`loaded ${id}`));
    return engines[id];
  });
  const a = await webllmChatCompletion({ model: DEFAULT_WEBLLM_MODEL, messages: [], tools: [] });
  assert.match(a.content, /8B/);
  const b = await webllmChatCompletion({ model: "Hermes-2-Pro-Mistral-7B-q4f16_1-MLC", messages: [], tools: [] });
  assert.match(b.content, /7B/);
  assert.equal(engines[DEFAULT_WEBLLM_MODEL].unloaded, 1, "old engine must be unloaded on switch");
  __resetEngineForTests();
});

test("a failed model load throws a clear error and allows a retry", async () => {
  __resetEngineForTests();
  let attempts = 0;
  __setEngineFactoryForTests(async () => {
    attempts += 1;
    if (attempts === 1) throw new Error("network down");
    return mockEngine(textAnswer("ok on retry"));
  });
  await assert.rejects(
    () => webllmChatCompletion({ model: DEFAULT_WEBLLM_MODEL, messages: [], tools: [] }),
    /Could not load the in-browser model.*network down/
  );
  const out = await webllmChatCompletion({ model: DEFAULT_WEBLLM_MODEL, messages: [], tools: [] });
  assert.equal(out.content, "ok on retry");
  assert.equal(attempts, 2);
  __resetEngineForTests();
});

test("an empty model response is an error, never a silent success", async () => {
  __resetEngineForTests();
  __setEngineFactoryForTests(async () => mockEngine({ choices: [] }));
  await assert.rejects(
    () => webllmChatCompletion({ model: DEFAULT_WEBLLM_MODEL, messages: [], tools: [] }),
    /without a message/
  );
  __resetEngineForTests();
});

test("progress handlers hear the load lifecycle", async () => {
  __resetEngineForTests();
  const seen = [];
  const off = onWebLLMProgress((r) => seen.push(r));
  __setEngineFactoryForTests(async () => mockEngine(textAnswer("hi")));
  await webllmChatCompletion({ model: DEFAULT_WEBLLM_MODEL, messages: [], tools: [] });
  off();
  assert.ok(seen.length >= 2, "start + ready reports expected");
  assert.equal(seen[0].progress, 0);
  assert.equal(seen[seen.length - 1].progress, 1);
  __resetEngineForTests();
});

test("an unknown model id falls back to the default", async () => {
  __resetEngineForTests();
  let loadedId = null;
  __setEngineFactoryForTests(async (id) => { loadedId = id; return mockEngine(textAnswer("ok")); });
  await webllmChatCompletion({ model: "not-a-real-model", messages: [], tools: [] });
  assert.equal(loadedId, DEFAULT_WEBLLM_MODEL);
  __resetEngineForTests();
});

test("a model that rejects tools is retried without them instead of failing", async () => {
  __resetEngineForTests();
  const engine = mockEngine((req) => {
    if (req.tools && req.tools.length) {
      throw new Error("Qwen2.5-1.5B-Instruct-q4f16_1-MLC is not supported for ChatCompletionRequest.tools.");
    }
    return textAnswer("The fleet is healthy, from the model alone.");
  });
  __setEngineFactoryForTests(async () => engine);
  const out = await webllmChatCompletion({
    model: DEFAULT_WEBLLM_MODEL,
    messages: [{ role: "user", content: "How is the fleet?" }],
    tools: [{ type: "function", function: { name: "website_get_fleet_state", parameters: { type: "object", properties: {} } } }],
  });
  assert.equal(out.content, "The fleet is healthy, from the model alone.");
  assert.equal(out.tool_calls.length, 0);
  // First attempt carried the tools; the retry did not.
  assert.equal(engine.calls.length, 2);
  assert.equal(engine.calls[0].tools.length, 1);
  assert.equal(engine.calls[1].tools, undefined);
  __resetEngineForTests();
});

test("a non-tools failure still throws a clear error", async () => {
  __resetEngineForTests();
  __setEngineFactoryForTests(async () => mockEngine(() => { throw new Error("WebGPU context lost"); }));
  await assert.rejects(
    () => webllmChatCompletion({
      model: DEFAULT_WEBLLM_MODEL,
      messages: [{ role: "user", content: "Hi" }],
      tools: [{ type: "function", function: { name: "website_get_fleet_state", parameters: { type: "object", properties: {} } } }],
    }),
    /failed to answer.*WebGPU context lost/
  );
  __resetEngineForTests();
});
