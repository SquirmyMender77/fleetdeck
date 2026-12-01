// Fleetdeck tests — engine with a scripted mock LLM.
// Verifies the agent loop, delegation, website tool dispatch, confirmation
// decline, peer decline, and fail-closed limits without any real model call.
// Run: node --test tests/engine.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { runNetwork, validateNetwork } from "../runtime/engine.js";
import { findAction, validateArgs } from "../site-actions.js";
import { createFleet } from "../fleet.js";

const dir = dirname(fileURLToPath(import.meta.url));
const siteDir = join(dir, "..");
const fleetNet = JSON.parse(readFileSync(join(siteDir, "fleet.network.json"), "utf8"));
const partsNet = JSON.parse(readFileSync(join(siteDir, "parts.network.json"), "utf8"));

const registry = { findAction, validateArgs };

// Scripted mock LLM: pops the next canned response on each call.
function mockChat(responses) {
  const queue = [...responses];
  const calls = [];
  const fn = async ({ messages, tools }) => {
    calls.push({ messages, tools: (tools || []).map((t) => t.function.name) });
    if (!queue.length) throw new Error("mock LLM ran out of scripted responses");
    return queue.shift();
  };
  fn.calls = calls;
  return fn;
}

function baseOpts(overrides) {
  return {
    llm: { baseUrl: "https://example.invalid/v1", apiKey: "test-key", model: "mock" },
    fleet: createFleet(42),
    actionRegistry: registry,
    ui: {
      confirmAction: async () => true,
      confirmPeer: async () => true,
    },
    onEvent: () => {},
    allowedPeerOrigins: new Set(),
    ...overrides,
  };
}

const text = (content) => ({ content, tool_calls: [] });
const tool = (id, name, args) => ({
  content: "",
  tool_calls: [{ id, type: "function", function: { name, arguments: JSON.stringify(args) } }],
});

test("simple answer with no tools returns the text", async () => {
  const chatFn = mockChat([text("The fleet is healthy.")]);
  const out = await runNetwork(fleetNet, "steward", "How is the fleet?", { ...baseOpts(), chatFn });
  assert.equal(out, "The fleet is healthy.");
  assert.equal(chatFn.calls.length, 1);
  // The model was offered the steward's tools (delegations + website tools).
  assert.ok(chatFn.calls[0].tools.includes("overseer"));
  assert.ok(chatFn.calls[0].tools.includes("website_get_fleet_state"));
});

test("delegation: steward asks overseer and relays the answer", async () => {
  const chatFn = mockChat([
    tool("c1", "overseer", { request: "Why is Prowlarr degraded?" }),
    text("Prowlarr is degraded because FlareSolverr stalled."),
    text("Prowlarr is degraded because FlareSolverr stalled — restart FlareSolverr via Prowlarr's page."),
  ]);
  const events = [];
  const out = await runNetwork(fleetNet, "steward", "Why is Prowlarr degraded?", {
    ...baseOpts(), chatFn, onEvent: (e) => events.push(e.type),
  });
  assert.match(out, /FlareSolverr/);
  assert.ok(events.includes("agent-start"));
  assert.ok(events.includes("tool-call"));
  assert.ok(events.includes("tool-result"));
});

test("website read tool runs and the result reaches the agent", async () => {
  const chatFn = mockChat([
    tool("c1", "website_get_fleet_state", {}),
    text("8 services, all healthy."),
  ]);
  const out = await runNetwork(fleetNet, "steward", "How is the fleet?", { ...baseOpts(), chatFn });
  assert.equal(out, "8 services, all healthy.");
  // The tool result the model saw was real fleet state.
  const toolMsg = chatFn.calls[1].messages.find((m) => m.role === "tool");
  const parsed = JSON.parse(toolMsg.content);
  assert.equal(parsed.status, "succeeded");
  assert.equal(parsed.result.counts.healthy, 8);
});

test("website write tool with a declined confirmation returns cancelled", async () => {
  const chatFn = mockChat([
    tool("c1", "website_restart_service", { service: "prowlarr" }),
    text("You declined, so nothing restarted."),
  ]);
  const ui = { confirmAction: async () => false, confirmPeer: async () => true };
  const fleet = createFleet(42);
  const out = await runNetwork(fleetNet, "steward", "Restart Prowlarr.", { ...baseOpts({ fleet, ui }), chatFn });
  assert.match(out, /declined/);
  // Nothing actually restarted.
  assert.equal(fleet.state.services.find((s) => s.id === "prowlarr").status, "healthy");
});

test("website write tool with approval really restarts the service", async () => {
  const chatFn = mockChat([
    tool("c1", "website_restart_service", { service: "prowlarr" }),
    text("Prowlarr is restarting and will be back shortly."),
  ]);
  const fleet = createFleet(42);
  await runNetwork(fleetNet, "steward", "Restart Prowlarr.", { ...baseOpts({ fleet }), chatFn });
  assert.equal(fleet.state.services.find((s) => s.id === "prowlarr").status, "down");
});

test("bad tool arguments are refused, not run", async () => {
  const chatFn = mockChat([
    tool("c1", "website_get_service_status", {}), // missing required 'service'
    text("I need a service name."),
  ]);
  const out = await runNetwork(fleetNet, "steward", "Check a service.", { ...baseOpts(), chatFn });
  assert.match(out, /need a service name/);
  const toolMsg = chatFn.calls[1].messages.find((m) => m.role === "tool");
  assert.equal(JSON.parse(toolMsg.content).status, "error");
});

test("unknown tool is reported as an error, never as success", async () => {
  const chatFn = mockChat([
    tool("c1", "website_delete_everything", {}),
    text("That tool does not exist."),
  ]);
  const out = await runNetwork(fleetNet, "steward", "Delete everything.", { ...baseOpts(), chatFn });
  assert.match(out, /does not exist/);
});

test("step limit stops a looping agent with a visible error", async () => {
  const net = JSON.parse(JSON.stringify(fleetNet));
  net.max_steps = 2;
  const chatFn = mockChat([
    tool("c1", "website_get_fleet_state", {}),
    tool("c2", "website_get_fleet_state", {}),
  ]);
  await assert.rejects(
    () => runNetwork(net, "steward", "Keep checking.", { ...baseOpts(), chatFn }),
    /step limit/
  );
});

test("peer call declined by the visitor sends nothing", async () => {
  const chatFn = mockChat([
    tool("c1", "peer_parts", { request: "What drive should I add?" }),
    text("You declined to contact the parts site."),
  ]);
  const ui = {
    confirmAction: async () => true,
    confirmPeer: async () => false,
  };
  let peerFetched = false;
  const fetchFn = async () => { peerFetched = true; throw new Error("should not fetch"); };
  const out = await runNetwork(fleetNet, "steward", "What drive should I add?", {
    ...baseOpts({ ui, fetchFn }), chatFn,
  });
  assert.match(out, /declined/);
  assert.equal(peerFetched, false, "no fetch may happen before consent");
});

test("parts network answers from its catalog tools via the mock", async () => {
  const chatFn = mockChat([
    tool("c1", "website_get_fleet_disk_state", {}),
    text("The media volume is 90% full. Add the Toshiba MG08ACA16TE 16 TB at $349.99."),
  ]);
  const out = await runNetwork(partsNet, "parts_advisor", "What drive should I add?", { ...baseOpts(), chatFn });
  assert.match(out, /Toshiba/);
  const toolMsg = chatFn.calls[1].messages.find((m) => m.role === "tool");
  const parsed = JSON.parse(toolMsg.content);
  assert.equal(parsed.status, "succeeded");
  assert.equal(parsed.result.mediaVolume.diskUsedPct, 90);
});

test("validateNetwork is exported and rejects a network with no agents", () => {
  assert.throws(() => validateNetwork({ tools: [] }, "x"), /no agents/);
});
