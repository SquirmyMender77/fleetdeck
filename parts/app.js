// Fleetdeck Parts page — mounts the parts peer network with its own chat.
// Same runtime, same fleet state (shared via localStorage), different network.

import { loadFleetOrCreate } from "../fleet.js";
import { findAction, validateArgs, ACTIONS } from "../site-actions.js";
import { runNetwork } from "../runtime/engine.js";
import { createUI } from "../runtime/ui.js";
import { chatCompletion } from "../runtime/llm.js";

const $ = (id) => document.getElementById(id);
const fleet = loadFleetOrCreate();

const ui = createUI({
  chatLog: $("chat-log"),
  traceLog: $("trace-log"),
  statusLine: $("status-line"),
});

let network = null;
let busy = false;

async function loadNetwork() {
  const res = await fetch("../parts.network.json");
  if (!res.ok) throw new Error(`Could not load parts.network.json (HTTP ${res.status}).`);
  network = await res.json();
}

const SAMPLE_QUERIES = [
  "The media volume is 90% full. What drive should I add?",
  "What is the cheapest 16 TB drive in the catalog?",
  "I need more RAM for the fleet. What fits?",
];

function renderChips() {
  const wrap = $("sample-chips");
  for (const q of SAMPLE_QUERIES) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "chip";
    b.textContent = q;
    b.addEventListener("click", () => ask(q));
    wrap.appendChild(b);
  }
}

async function ask(text) {
  const q = (text || "").trim();
  if (!q || busy) return;
  if (!network) {
    ui.addErrorMessage("The agent network is still loading. Try again in a moment.");
    return;
  }
  const profile = ui.profile;
  if (!profile.apiKey) {
    ui.addErrorMessage("No API key set. Open ⚙ AI model settings, pick a provider, and paste a key (OpenRouter has a free model). Your key stays in this browser.");
    openSettings();
    return;
  }
  busy = true;
  $("send-btn").disabled = true;
  ui.addUserMessage(q);
  ui.clearTrace();
  try {
    const answer = await runNetwork(network, "parts_advisor", q, {
      llm: { baseUrl: profile.providerUrl, apiKey: profile.apiKey, model: profile.model },
      chatFn: chatCompletion,
      fleet,
      actionRegistry: { findAction, validateArgs, actions: ACTIONS },
      ui,
      onEvent: (ev) => ui.onEvent(ev),
      allowedPeerOrigins: ui.allowedPeerOrigins,
    });
    ui.addAgentMessage(answer || "(The advisor came back with no answer.)");
  } catch (e) {
    ui.addErrorMessage(`The advisor could not finish that: ${e.message}`);
    ui.addTrace(`Error: ${e.message}`, "warn");
  } finally {
    busy = false;
    $("send-btn").disabled = false;
  }
}

function openSettings() {
  $("settings-drawer").hidden = false;
  ui.buildSettingsPanel($("settings-panel"));
}
function closeSettings() {
  $("settings-drawer").hidden = true;
}

$("chat-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const input = $("chat-input");
  const q = input.value;
  input.value = "";
  ask(q);
});
$("settings-btn").addEventListener("click", openSettings);
$("settings-close").addEventListener("click", closeSettings);

renderChips();
loadNetwork()
  .then(() => {
    ui.addAgentMessage("Ask me about drives, RAM, or cases for the fleet. I match the need to the catalog and the fleet's real disk numbers.");
    ui.addTrace("Network loaded: parts (1 agent).", "info");
  })
  .catch((e) => {
    ui.addErrorMessage(`Could not load the agent network: ${e.message}`);
  });
