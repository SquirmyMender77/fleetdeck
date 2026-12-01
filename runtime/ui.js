// Fleetdeck runtime — UI.
// Chat rendering, confirmation dialogs (the runtime, not the model, owns
// confirmation), peer consent cards, the observable-execution trace panel,
// and the BYOK settings panel. No secrets are ever rendered: keys are shown
// masked, and traces show tool names and statuses, never key material.

import { loadProfile, saveProfile, clearProfile, applyPreset, profileSummary } from "./settings.js";
import { PROVIDER_PRESETS } from "./llm.js";
import { WEBLLM_MODELS, webgpuAvailable, onWebLLMProgress } from "./webllm.js";

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined && text !== null) n.textContent = text;
  return n;
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

// Minimal Markdown: paragraphs, **bold**, `code`, line breaks, and simple
// bullet lists. Enough for agent answers; no raw HTML from model output.
export function renderMarkdown(text) {
  const lines = String(text || "").split("\n");
  let html = "";
  let inList = false;
  for (const raw of lines) {
    const line = raw.trim();
    if (line.startsWith("- ") || line.startsWith("* ")) {
      if (!inList) { html += "<ul>"; inList = true; }
      html += `<li>${inlineMd(line.slice(2))}</li>`;
      continue;
    }
    if (inList) { html += "</ul>"; inList = false; }
    if (!line) continue;
    html += `<p>${inlineMd(line)}</p>`;
  }
  if (inList) html += "</ul>";
  return html || "<p></p>";
}

function inlineMd(s) {
  let out = escapeHtml(s);
  out = out.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  out = out.replace(/`([^`]+)`/g, "<code>$1</code>");
  return out;
}

export function createUI(refs) {
  const { chatLog, traceLog, statusLine } = refs;
  const allowedPeerOrigins = new Set();
  let profile = loadProfile();

  function setStatus(text) {
    if (statusLine) statusLine.textContent = text;
  }

  function refreshStatus() {
    setStatus(`Model: ${profileSummary(profile)} — the crew runs in your browser; the key is yours and never leaves it except to your provider.`);
  }

  function addMessage(role, html) {
    const wrap = el("div", `msg msg-${role}`);
    const body = el("div", "msg-body");
    body.innerHTML = html;
    wrap.appendChild(body);
    chatLog.appendChild(wrap);
    chatLog.scrollTop = chatLog.scrollHeight;
    return wrap;
  }

  function addUserMessage(text) {
    return addMessage("user", `<p>${escapeHtml(text)}</p>`);
  }

  function addAgentMessage(text) {
    return addMessage("agent", renderMarkdown(text));
  }

  function addErrorMessage(text) {
    return addMessage("error", `<p>${escapeHtml(text)}</p>`);
  }

  function addTrace(text, kind) {
    if (!traceLog) return;
    const line = el("div", `trace-line trace-${kind || "info"}`);
    line.textContent = `${new Date().toLocaleTimeString()} ${text}`;
    traceLog.appendChild(line);
    traceLog.scrollTop = traceLog.scrollHeight;
  }

  function clearTrace() {
    if (traceLog) traceLog.innerHTML = "";
  }

  // Generic modal: returns a Promise<boolean>. `build` fills the dialog body.
  // Only one modal at a time; the page behind it is inert until answered.
  function askDialog({ title, bodyHtml, confirmLabel, cancelLabel }) {
    return new Promise((resolve) => {
      const overlay = el("div", "modal-overlay");
      const dialog = el("div", "modal");
      dialog.setAttribute("role", "dialog");
      dialog.setAttribute("aria-label", title);
      dialog.innerHTML = `<h3>${escapeHtml(title)}</h3><div class="modal-body">${bodyHtml}</div>`;
      const row = el("div", "modal-actions");
      const ok = el("button", "btn btn-primary", confirmLabel || "Confirm");
      const cancel = el("button", "btn", cancelLabel || "Cancel");
      ok.addEventListener("click", () => { document.body.removeChild(overlay); resolve(true); });
      cancel.addEventListener("click", () => { document.body.removeChild(overlay); resolve(false); });
      row.appendChild(cancel);
      row.appendChild(ok);
      dialog.appendChild(row);
      overlay.appendChild(dialog);
      document.body.appendChild(overlay);
      ok.focus();
    });
  }

  // Confirmation before a write / irreversible site action.
  async function confirmAction({ action, effect, args, label }) {
    const argsHtml = `<pre>${escapeHtml(JSON.stringify(args, null, 2))}</pre>`;
    return askDialog({
      title: effect === "irreversible" ? "Confirm: this cannot be undone" : "Confirm this change",
      bodyHtml: `<p>${escapeHtml(label || "")}</p><p><strong>Action:</strong> ${escapeHtml(action)}</p><p><strong>Arguments:</strong></p>${argsHtml}`,
      confirmLabel: effect === "irreversible" ? "Yes, do it" : "Yes, apply it",
      cancelLabel: "Cancel",
    });
  }

  // Consent before contacting a peer origin.
  async function confirmPeer({ origin, purpose, preview }) {
    const ok = await askDialog({
      title: "Contact another agent site?",
      bodyHtml: `<p><strong>Origin:</strong> ${escapeHtml(origin)}</p><p><strong>Purpose:</strong> ${escapeHtml(purpose)}</p><p><strong>Request (first 140 characters):</strong></p><p class="quote">${escapeHtml(preview || "")}</p><p>The peer runs in your browser on your key. Your key is never sent to the peer site.</p>`,
      confirmLabel: "Allow this site",
      cancelLabel: "Decline",
    });
    if (ok) allowedPeerOrigins.add(origin);
    return ok;
  }

  // Settings panel: provider preset, provider URL, model, key. Save/clear.
  // The WebLLM (in-browser) provider needs no key and no URL: it shows a
  // model picker and a load-status line instead. The panel rebuilds when the
  // preset changes so the fields always match the provider.
  function buildSettingsPanel(container) {
    container.innerHTML = "";
    const p = profile;
    const isWebLLM = p.providerId === "webllm";
    const wrap = el("div", "settings");
    wrap.innerHTML = isWebLLM
      ? `<h3>Model settings</h3>
      <p><strong>In-browser model (default).</strong> No key needed — the model runs on your
      GPU in this browser (WebGPU). First use downloads the model once (~5 GB) and the browser
      caches it for later. Your messages never leave this browser on this setting.</p>`
      : `<h3>Model settings</h3>
      <p>Your key stays in this browser and is sent only to the provider you pick. The site host never pays for and never sees it.</p>`;
    const mkField = (label, input) => {
      const l = el("label", "field");
      l.appendChild(el("span", "field-label", label));
      l.appendChild(input);
      return l;
    };
    const preset = document.createElement("select");
    for (const pr of PROVIDER_PRESETS) {
      const o = document.createElement("option");
      o.value = pr.id; o.textContent = pr.label;
      if (pr.id === p.providerId) o.selected = true;
      preset.appendChild(o);
    }
    preset.addEventListener("change", () => {
      profile = applyPreset(profile, preset.value);
      saveProfile(profile);
      refreshStatus();
      buildSettingsPanel(container);
    });
    wrap.appendChild(mkField("Provider", preset));
    let url = null, model = null, key = null;
    if (isWebLLM) {
      const status = el("p", "fine");
      status.id = "webllm-status";
      status.textContent = webgpuAvailable()
        ? "WebGPU is available in this browser. The model loads on first chat (or in the background)."
        : "WebGPU is not available in this browser, so the in-browser model cannot run here. Pick OpenRouter (free key) or Ollama below.";
      wrap.appendChild(status);
      model = document.createElement("select");
      for (const m of WEBLLM_MODELS) {
        const o = document.createElement("option");
        o.value = m.id; o.textContent = m.label;
        if (m.id === p.model) o.selected = true;
        model.appendChild(o);
      }
      wrap.appendChild(mkField("In-browser model", model));
    } else {
      url = document.createElement("input");
      url.type = "text"; url.value = p.providerUrl; url.placeholder = "https://openrouter.ai/api/v1";
      model = document.createElement("input");
      model.type = "text"; model.value = p.model; model.placeholder = "google/gemma-4-31b-it:free";
      key = document.createElement("input");
      key.type = "password"; key.value = p.apiKey; key.placeholder = "Paste your provider key";
      key.autocomplete = "off";
      wrap.appendChild(mkField("Provider URL", url));
      wrap.appendChild(mkField("Model", model));
      wrap.appendChild(mkField("API key", key));
    }
    const row = el("div", "modal-actions");
    const save = el("button", "btn btn-primary", "Save and start");
    const del = el("button", "btn", "Delete saved setup");
    save.addEventListener("click", () => {
      if (isWebLLM) {
        profile = { providerId: "webllm", providerUrl: "", model: model.value, apiKey: "" };
      } else {
        profile = { providerId: preset.value, providerUrl: url.value.trim(), model: model.value.trim(), apiKey: key.value.trim() };
      }
      saveProfile(profile);
      refreshStatus();
      addTrace(`Settings saved: ${profileSummary(profile)}`, "info");
    });
    del.addEventListener("click", () => {
      profile = clearProfile();
      saveProfile(profile);
      refreshStatus();
      addTrace("Saved setup deleted.", "info");
      buildSettingsPanel(container);
    });
    row.appendChild(del);
    row.appendChild(save);
    wrap.appendChild(row);
    container.appendChild(wrap);
  }

  // WebLLM load progress: keep the status line and the settings status (when
  // the panel is open) honest while the model downloads / loads.
  onWebLLMProgress((r) => {
    const s = document.getElementById("webllm-status");
    if (s) {
      s.textContent = r.progress >= 1
        ? `Model ready: ${r.text}`
        : `Model loading — ${Math.round(r.progress * 100)}% · ${r.text}`;
    }
    if (r.progress < 1) {
      setStatus(`Model: ${profileSummary(profile)} — downloading the in-browser model (${Math.round(r.progress * 100)}%)…`);
    } else {
      refreshStatus();
    }
  });

  refreshStatus();

  return {
    get profile() { return profile; },
    setProfile(next) { profile = next; saveProfile(profile); refreshStatus(); },
    allowedPeerOrigins,
    addMessage, addUserMessage, addAgentMessage, addErrorMessage,
    addTrace, clearTrace, setStatus, refreshStatus,
    confirmAction, confirmPeer, buildSettingsPanel,
    onEvent(ev) {
      switch (ev.type) {
        case "agent-start": addTrace(`Agent ${ev.agent} started`, "agent"); break;
        case "agent-done": addTrace(`Agent ${ev.agent} finished (${ev.steps} steps)`, "agent"); break;
        case "tool-call": addTrace(`  ${ev.agent} calls ${ev.tool}`, "tool"); break;
        case "tool-result": addTrace(`  ${ev.tool} → ${ev.status}`, ev.status === "succeeded" ? "ok" : "warn"); break;
        case "peer-call": addTrace(`  ${ev.agent} calls peer ${ev.peer}`, "tool"); break;
        default: break;
      }
    },
  };
}
