// Fleetdeck page binding.
// Loads the demo fleet, ticks it, renders the deck, and mounts the assistant:
// the fleet network runs in this page's runtime on the visitor's provider/key.

import { loadFleetOrCreate, tick, saveFleet } from "./fleet.js";
import { ACTIONS, findAction, validateArgs } from "./site-actions.js";
import { runNetwork } from "./runtime/engine.js";
import { createUI } from "./runtime/ui.js";
import { chatCompletion } from "./runtime/llm.js";

const $ = (id) => document.getElementById(id);

const fleet = loadFleetOrCreate();
window.App = { page: { fleet } };

const ui = createUI({
  chatLog: $("chat-log"),
  traceLog: $("trace-log"),
  statusLine: $("status-line"),
});

let network = null;
let manifest = null;
let busy = false;

async function loadNetwork() {
  const [netRes, manRes] = await Promise.all([
    fetch("fleet.network.json"),
    fetch("agent-manifest.json"),
  ]);
  if (!netRes.ok) throw new Error(`Could not load fleet.network.json (HTTP ${netRes.status}).`);
  if (!manRes.ok) throw new Error(`Could not load agent-manifest.json (HTTP ${manRes.status}).`);
  network = await netRes.json();
  manifest = await manRes.json();
}

// ---- Deck rendering ----

function statusDot(status) {
  return status === "healthy" ? "●" : status === "degraded" ? "◐" : "○";
}

function renderFleet() {
  const wrap = $("services");
  wrap.innerHTML = "";
  let healthy = 0, degraded = 0, down = 0;
  for (const s of fleet.state.services) {
    if (s.status === "healthy") healthy++;
    else if (s.status === "degraded") degraded++;
    else down++;
    const card = document.createElement("article");
    card.className = `service service-${s.status}`;
    card.innerHTML = `
      <h3><span class="dot" aria-hidden="true">${statusDot(s.status)}</span> ${s.name}</h3>
      <p class="kind">${s.kind} · v${s.version} · :${s.port}</p>
      <dl>
        <div><dt>Status</dt><dd>${s.status}</dd></div>
        <div><dt>CPU</dt><dd>${s.cpu}%</dd></div>
        <div><dt>Memory</dt><dd>${s.memPct}%</dd></div>
        <div><dt>Disk</dt><dd>${s.diskUsedPct}%</dd></div>
        <div><dt>Uptime</dt><dd>${Math.round(s.uptimeHrs)}h</dd></div>
      </dl>
      <div class="bar" role="img" aria-label="Disk ${s.diskUsedPct}% used"><span style="width:${s.diskUsedPct}%"></span></div>`;
    wrap.appendChild(card);
  }
  const open = fleet.state.incidents.filter((i) => i.status !== "resolved").length;
  $("fleet-summary").textContent = `${healthy} healthy · ${degraded} degraded · ${down} down · ${open} open incident${open === 1 ? "" : "s"}`;

  const incList = $("incidents");
  incList.innerHTML = "";
  const openIncidents = fleet.state.incidents.filter((i) => i.status !== "resolved").slice().reverse();
  if (!openIncidents.length) {
    incList.innerHTML = "<li class=\"quiet\">No open incidents. The fleet is quiet.</li>";
  } else {
    for (const inc of openIncidents) {
      const li = document.createElement("li");
      li.innerHTML = `<strong>${inc.id}</strong> · ${inc.title} <span class="tag">${inc.status}</span> <span class="fine">${new Date(inc.openedAt).toLocaleTimeString()}</span>`;
      incList.appendChild(li);
    }
  }

  const b = fleet.state.backups;
  $("backups").innerHTML = `Last verified backup <strong>${new Date(b.lastOk).toLocaleDateString()}</strong> (${b.sizeGb} GB) · next due <strong>${new Date(b.nextDue).toLocaleDateString()}</strong>`;
  const taskList = $("tasks");
  taskList.innerHTML = "";
  for (const t of fleet.state.tasks) {
    const li = document.createElement("li");
    li.innerHTML = `<strong>${t.id}</strong> · ${t.title} <span class="tag">${t.status}</span>`;
    taskList.appendChild(li);
  }
}

function startTicking() {
  setInterval(() => {
    tick(fleet);
    saveFleet(fleet);
    renderFleet();
  }, 5000);
}

// ---- Assistant ----

const SAMPLE_QUERIES = [
  "What's the health of the fleet right now?",
  "Why is Prowlarr degraded, and what should I do?",
  "The media volume is almost full — what drive should I add?",
  "How do backups work here?",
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
    const answer = await runNetwork(network, "steward", q, {
      llm: { baseUrl: profile.providerUrl, apiKey: profile.apiKey, model: profile.model },
      chatFn: chatCompletion,
      fleet,
      actionRegistry: { findAction, validateArgs, actions: ACTIONS },
      ui,
      onEvent: (ev) => ui.onEvent(ev),
      allowedPeerOrigins: ui.allowedPeerOrigins,
    });
    ui.addAgentMessage(answer || "(The crew came back with no answer.)");
  } catch (e) {
    ui.addErrorMessage(`The crew could not finish that: ${e.message}`);
    ui.addTrace(`Error: ${e.message}`, "warn");
  } finally {
    busy = false;
    $("send-btn").disabled = false;
    renderFleet();
    saveFleet(fleet);
  }
}

// ---- Settings drawer ----

function openSettings() {
  $("settings-drawer").hidden = false;
  ui.buildSettingsPanel($("settings-panel"));
}
function closeSettings() {
  $("settings-drawer").hidden = true;
}

// ---- Boot ----

$("chat-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const input = $("chat-input");
  const q = input.value;
  input.value = "";
  ask(q);
});
$("settings-btn").addEventListener("click", openSettings);
$("settings-close").addEventListener("click", closeSettings);

renderFleet();
renderChips();
startTicking();
loadNetwork()
  .then(() => {
    ui.addAgentMessage("Hi — I'm Steward, front of the Fleetdeck crew. Ask me about the fleet, or tell me to do something. Try one of the sample questions below.");
    ui.addTrace("Network loaded: fleet (5 agents) + parts peer.", "info");
  })
  .catch((e) => {
    ui.addErrorMessage(`Could not load the agent network: ${e.message}`);
  });
