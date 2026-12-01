// Fleetdeck runtime — engine.
// Validates a network definition, then runs the agent loop in the browser:
// system prompt from the agent's instructions, tools as OpenAI function
// schemas, tool-call dispatch (site actions, sub-agents, peer networks),
// bounded execution, and fail-closed errors.
//
// The engine never invents a result. A tool that cannot be validated,
// resolved or authorized is not run, and the failure is reported to the
// invoking agent as a tool error — never as a success.

import { chatCompletion } from "./llm.js";
import { resolvePeerNetwork, isSameOrigin } from "./peer.js";

export const DEFAULT_MAX_STEPS = 12;
export const MAX_DELEGATION_DEPTH = 3;
export const MAX_PEER_CALLS_PER_MESSAGE = 4;
export const ELAPSED_BUDGET_MS = 300000; // 5 minutes per visitor message

// Replace {key} placeholders from the network's commondefs.replacement_strings.
export function applyReplacements(text, network) {
  const map = (network.commondefs && network.commondefs.replacement_strings) || {};
  let out = String(text || "");
  for (const [key, value] of Object.entries(map)) {
    out = out.split(`{${key}}`).join(String(value));
  }
  return out;
}

// Validate a network definition. `frontAgent` is the manifest's front_man for
// the network (required). Throws a clear Error on the first problem found.
export function validateNetwork(network, frontAgent) {
  if (!network || typeof network !== "object") throw new Error("Network definition is not an object.");
  if (!Array.isArray(network.tools) || network.tools.length === 0) {
    throw new Error("Network definition has no agents (tools must be a non-empty array).");
  }
  const names = new Set();
  for (const agent of network.tools) {
    if (!agent.name || typeof agent.name !== "string") throw new Error("An agent in the network has no name.");
    if (names.has(agent.name)) throw new Error(`Duplicate agent name '${agent.name}' in the network.`);
    names.add(agent.name);
    if (!agent.function || typeof agent.function.description !== "string" || !agent.function.description.trim()) {
      throw new Error(`Agent '${agent.name}' has no function description.`);
    }
    if (typeof agent.instructions !== "string" || !agent.instructions.trim()) {
      throw new Error(`Agent '${agent.name}' has no instructions.`);
    }
    if (!Array.isArray(agent.tools)) throw new Error(`Agent '${agent.name}' has no tools list.`);
    if (!agent.function.parameters || agent.function.parameters.type !== "object") {
      throw new Error(`Agent '${agent.name}' has no JSON Schema parameters.`);
    }
  }
  if (frontAgent && !names.has(frontAgent)) {
    throw new Error(`Front agent '${frontAgent}' is not defined in the network.`);
  }
  // Every delegated name must resolve to an agent in this network or a URL.
  for (const agent of network.tools) {
    for (const callee of agent.tools) {
      if (typeof callee !== "string") throw new Error(`Agent '${agent.name}' lists a non-string tool.`);
      if (callee.startsWith("http://") || callee.startsWith("https://")) continue;
      if (!names.has(callee)) {
        throw new Error(`Agent '${agent.name}' calls '${callee}', which is not an agent in this network or a URL.`);
      }
    }
  }
  return true;
}

// Validate that every website_* tool an agent lists exists in the registry.
export function validateWebsiteTools(network, actionRegistry) {
  for (const agent of network.tools) {
    for (const name of agent.website_tools || []) {
      if (!actionRegistry.findAction(name)) {
        throw new Error(`Agent '${agent.name}' lists website tool '${name}', which is not a registered site action.`);
      }
    }
  }
  return true;
}

function peerToolName(peerUrl) {
  const name = peerUrl.split("/").filter(Boolean).pop() || "peer";
  return "peer_" + name.replace(/[^a-zA-Z0-9_-]/g, "_");
}

// Build the OpenAI tools array for one agent: sub-agents, peer networks and
// website_* actions, each as a function schema.
function buildToolsForAgent(agent, network, actionRegistry) {
  const tools = [];
  const agentByName = new Map(network.tools.map((a) => [a.name, a]));
  for (const callee of agent.tools) {
    if (callee.startsWith("http://") || callee.startsWith("https://")) {
      const label = callee.split("/").filter(Boolean).pop() || callee;
      tools.push({
        type: "function",
        function: {
          name: peerToolName(callee),
          description: `Ask the ${label} peer agent network at ${callee}. Give the request in plain language. The visitor must agree first.`,
          parameters: {
            type: "object",
            properties: { request: { type: "string", description: "The request in plain language." } },
            required: ["request"],
          },
        },
        _peerUrl: callee,
      });
    } else {
      const sub = agentByName.get(callee);
      tools.push({
        type: "function",
        function: {
          name: sub.name,
          description: sub.function.description,
          parameters: sub.function.parameters,
        },
        _subAgent: sub.name,
      });
    }
  }
  for (const name of agent.website_tools || []) {
    const action = actionRegistry.findAction(name);
    if (!action) continue;
    tools.push({
      type: "function",
      function: {
        name: "website_" + action.name,
        description: action.description,
        parameters: action.parameters,
      },
      _websiteAction: action.name,
    });
  }
  return tools;
}

// Run one agent. Returns the agent's final text answer.
// `ctx` carries: llm (profile + chatFn), fleet, actionRegistry, ui hooks,
// depth, peerCallCount, deadline, allowedPeerOrigins (session set).
export async function runAgent(network, agentName, request, ctx) {
  const agentByName = new Map(network.tools.map((a) => [a.name, a]));
  const agent = agentByName.get(agentName);
  if (!agent) throw new Error(`Agent '${agentName}' is not defined in this network.`);
  if (ctx.depth > MAX_DELEGATION_DEPTH) {
    throw new Error(`Delegation depth limit reached at '${agentName}'.`);
  }
  const system = applyReplacements(agent.instructions, network);
  const tools = buildToolsForAgent(agent, network, ctx.actionRegistry);
  const messages = [
    { role: "system", content: system },
    { role: "user", content: request },
  ];
  const maxSteps = (network.max_steps && Number.isInteger(network.max_steps) && network.max_steps > 0)
    ? network.max_steps : DEFAULT_MAX_STEPS;
  const startedAt = Date.now();
  ctx.onEvent({ type: "agent-start", agent: agentName, depth: ctx.depth });

  for (let step = 0; step < maxSteps; step++) {
    if (Date.now() > ctx.deadline) {
      throw new Error(`Execution time budget reached while '${agentName}' was working.`);
    }
    const msg = await ctx.chatFn({
      baseUrl: ctx.llm.baseUrl, apiKey: ctx.llm.apiKey, model: ctx.llm.model,
      messages, tools: tools.map(({ _peerUrl, _subAgent, _websiteAction, ...t }) => t),
    });
    messages.push({ role: "assistant", content: msg.content || "", tool_calls: msg.tool_calls.length ? msg.tool_calls : undefined });
    if (!msg.tool_calls.length) {
      ctx.onEvent({ type: "agent-done", agent: agentName, steps: step + 1, ms: Date.now() - startedAt });
      return msg.content || "";
    }
    for (const call of msg.tool_calls) {
      if (Date.now() > ctx.deadline) throw new Error(`Execution time budget reached while '${agentName}' was working.`);
      const result = await dispatchToolCall(call, { network, agent, ctx, messages });
      messages.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify(result) });
    }
  }
  throw new Error(`Agent '${agentName}' reached its step limit (${maxSteps}) without finishing.`);
}

async function dispatchToolCall(call, { network, agent, ctx }) {
  const fn = call.function || {};
  const name = fn.name || "";
  let args = {};
  try { args = JSON.parse(fn.arguments || "{}"); } catch (_) {
    return { status: "error", error: `Tool '${name}' was called with arguments that are not valid JSON.` };
  }
  ctx.onEvent({ type: "tool-call", agent: agent.name, tool: name, args });

  // Website action.
  if (name.startsWith("website_")) {
    const actionName = name.slice("website_".length);
    const action = ctx.actionRegistry.findAction(actionName);
    if (!action) return { status: "error", error: `Unknown site action '${actionName}'.` };
    const argError = ctx.actionRegistry.validateArgs(action, args);
    if (argError) return { status: "error", error: argError };
    if (action.effect !== "read") {
      const approved = await ctx.ui.confirmAction({
        action: action.name, effect: action.effect, args,
        label: action.effect === "irreversible"
          ? `This cannot be undone. ${action.description}`
          : action.description,
      });
      if (!approved) {
        ctx.onEvent({ type: "tool-result", agent: agent.name, tool: name, status: "cancelled" });
        return { status: "cancelled", note: "The visitor declined. Nothing happened." };
      }
    }
    let out;
    try {
      out = await action.handler(ctx.fleet, args);
    } catch (e) {
      ctx.onEvent({ type: "tool-result", agent: agent.name, tool: name, status: "unknown" });
      return { status: "unknown", error: `The action started but its outcome is unknown (${e.message}). Ask the visitor to check the page. Do not retry.` };
    }
    const ok = out && out.ok !== false;
    ctx.onEvent({ type: "tool-result", agent: agent.name, tool: name, status: ok ? "succeeded" : "refused" });
    return { status: "succeeded", result: out };
  }

  // Peer network.
  if (name.startsWith("peer_")) {
    const agentByName = new Map(network.tools.map((a) => [a.name, a]));
    const entry = (agent.tools || []).find((t) => typeof t === "string" && t.startsWith("http") && peerToolName(t) === name);
    if (!entry) return { status: "error", error: `Unknown peer tool '${name}'.` };
    if (ctx.peerCallCount.count >= MAX_PEER_CALLS_PER_MESSAGE) {
      return { status: "error", error: "Peer call limit reached for this message." };
    }
    if (ctx.peerCallCount.byUrl[entry]) {
      return { status: "error", error: "This partner was already asked once in this message." };
    }
    const request = typeof args.request === "string" ? args.request : "";
    if (!isSameOrigin(entry) && !ctx.allowedPeerOrigins.has(new URL(entry).origin)) {
      const approved = await ctx.ui.confirmPeer({
        origin: new URL(entry).origin,
        purpose: `Ask the ${entry.split("/").filter(Boolean).pop()} agent network`,
        preview: request.slice(0, 140),
      });
      if (!approved) {
        ctx.onEvent({ type: "tool-result", agent: agent.name, tool: name, status: "cancelled" });
        return { status: "cancelled", note: "The user declined to contact the peer site. Nothing was sent." };
      }
      ctx.allowedPeerOrigins.add(new URL(entry).origin);
    }
    ctx.peerCallCount.count += 1;
    ctx.peerCallCount.byUrl[entry] = true;
    ctx.onEvent({ type: "peer-call", agent: agent.name, peer: entry });
    let peer;
    try {
      peer = await resolvePeerNetwork(entry, ctx.fetchFn);
    } catch (e) {
      ctx.onEvent({ type: "tool-result", agent: agent.name, tool: name, status: "error" });
      return { status: "error", error: e.message };
    }
    try {
      const answer = await runAgent(peer.network, peer.frontAgent, request, {
        ...ctx, depth: ctx.depth + 1,
      });
      ctx.onEvent({ type: "tool-result", agent: agent.name, tool: name, status: "succeeded" });
      return { status: "succeeded", result: { peer: peer.name, answer } };
    } catch (e) {
      ctx.onEvent({ type: "tool-result", agent: agent.name, tool: name, status: "error" });
      return { status: "error", error: e.message };
    }
  }

  // Sub-agent.
  const agentByName = new Map(network.tools.map((a) => [a.name, a]));
  if (agentByName.has(name)) {
    const request = typeof args.request === "string" ? args.request : "";
    try {
      const answer = await runAgent(network, name, request, { ...ctx, depth: ctx.depth + 1 });
      ctx.onEvent({ type: "tool-result", agent: agent.name, tool: name, status: "succeeded" });
      return { status: "succeeded", result: { agent: name, answer } };
    } catch (e) {
      ctx.onEvent({ type: "tool-result", agent: agent.name, tool: name, status: "error" });
      return { status: "error", error: e.message };
    }
  }

  return { status: "error", error: `Unknown tool '${name}'.` };
}

// Run a whole network from its front agent. `ui` provides confirmAction and
// confirmPeer (both return a Promise<boolean>); `onEvent` receives trace
// events. Returns the front agent's final answer.
export async function runNetwork(network, frontAgent, request, opts) {
  validateNetwork(network, frontAgent);
  validateWebsiteTools(network, opts.actionRegistry);
  const deadline = Date.now() + (opts.elapsedBudgetMs || ELAPSED_BUDGET_MS);
  const ctx = {
    llm: opts.llm,
    chatFn: opts.chatFn || chatCompletion,
    fetchFn: opts.fetchFn,
    fleet: opts.fleet,
    actionRegistry: opts.actionRegistry,
    ui: opts.ui,
    onEvent: opts.onEvent || (() => {}),
    depth: 0,
    peerCallCount: { count: 0, byUrl: {} },
    allowedPeerOrigins: opts.allowedPeerOrigins || new Set(),
    deadline,
  };
  return runAgent(network, frontAgent, request, ctx);
}
