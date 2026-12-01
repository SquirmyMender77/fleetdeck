// Fleetdeck LIVE test — runs the real engine against a real model (Ollama
// on Preston's PC, qwen3:8b, via the OpenAI-compatible endpoint) with a
// scripted UI that approves reads and declines writes.
// Run: node live-test.mjs [question]
// Requires an SSH tunnel: ssh -L 11434:127.0.0.1:11434 -p 2222 preston@100.93.204.115 -N
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { runNetwork } from "./runtime/engine.js";
import { chatCompletion } from "./runtime/llm.js";
import { findAction, validateArgs } from "./site-actions.js";
import { createFleet, tick } from "./fleet.js";

const dir = dirname(fileURLToPath(import.meta.url));
const fleetNet = JSON.parse(readFileSync(join(dir, "fleet.network.json"), "utf8"));

const question = process.argv[2] || "What's the health of the fleet right now?";

const fleet = createFleet(1234);
// Make the fleet interesting: degrade Prowlarr so there is something to diagnose.
const prowlarr = fleet.state.services.find((s) => s.id === "prowlarr");
prowlarr.status = "degraded";
prowlarr.cpu = 87;
fleet.state.incidents.push({
  id: "inc-1", serviceId: "prowlarr", severity: "warning",
  title: "Prowlarr is degraded: high CPU and slow responses",
  openedAt: new Date().toISOString(), status: "open", notes: "",
});
for (let i = 0; i < 3; i++) tick(fleet);

const events = [];
const ui = {
  confirmAction: async ({ action, effect }) => {
    console.log(`[ui] confirm ${effect} action ${action} -> DECLINED (live test declines all writes)`);
    return false;
  },
  confirmPeer: async ({ origin }) => {
    console.log(`[ui] confirm peer ${origin} -> DECLINED (live test declines peers)`);
    return false;
  },
};

console.log(`Question: ${question}`);
console.log("Model: qwen3:8b via Ollama (http://127.0.0.1:11434/v1) — this can take a couple of minutes.");
const t0 = Date.now();
try {
  const answer = await runNetwork(fleetNet, "steward", question, {
    llm: { baseUrl: "http://127.0.0.1:11434/v1", apiKey: "ollama", model: "qwen3:8b" },
    chatFn: chatCompletion,
    fleet,
    actionRegistry: { findAction, validateArgs },
    ui,
    onEvent: (ev) => {
      events.push(ev);
      if (ev.type === "agent-start") console.log(`[trace] agent ${ev.agent} started`);
      if (ev.type === "tool-call") console.log(`[trace]   ${ev.agent} calls ${ev.tool}`);
      if (ev.type === "tool-result") console.log(`[trace]   ${ev.tool} -> ${ev.status}`);
      if (ev.type === "agent-done") console.log(`[trace] agent ${ev.agent} done (${ev.steps} steps)`);
    },
    allowedPeerOrigins: new Set(),
  });
  console.log(`\n--- ANSWER (${((Date.now() - t0) / 1000).toFixed(1)}s, ${events.filter((e) => e.type === "tool-call").length} tool calls) ---`);
  console.log(answer);
} catch (e) {
  console.log(`\n--- FAILED after ${((Date.now() - t0) / 1000).toFixed(1)}s ---`);
  console.log(e.message);
  process.exit(1);
}
