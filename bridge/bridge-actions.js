// Fleetdeck action bridge — the reads this site shares with other agent sites.
// Loaded in a hidden frame by a caller runtime. The caller posts
// {id, action, args}; this page runs the action against the shared demo fleet
// (same origin, same localStorage state as the main page) and posts back
// {id, result}. Only the reads in BRIDGE_SHARED_ACTIONS are available here;
// writes never leave the Fleetdeck page itself.
//
// Message shape is deliberately small and explicit; any message that is not
// a well-formed action call is ignored.

import { loadFleetOrCreate } from "../fleet.js";
import { findAction, validateArgs, BRIDGE_SHARED_ACTIONS } from "../site-actions.js";

const fleet = loadFleetOrCreate();

window.addEventListener("message", async (event) => {
  const data = event.data;
  if (!data || typeof data !== "object" || data.type !== "fleetdeck-action") return;
  const { id, action: name, args } = data;
  const reply = (result) => {
    event.source.postMessage({ type: "fleetdeck-action-result", id, result }, { targetOrigin: event.origin });
  };
  if (!BRIDGE_SHARED_ACTIONS.includes(name)) {
    reply({ status: "error", error: `Action '${name}' is not shared with other sites.` });
    return;
  }
  const action = findAction(name);
  if (!action) {
    reply({ status: "error", error: `Unknown action '${name}'.` });
    return;
  }
  const argError = validateArgs(action, args || {});
  if (argError) {
    reply({ status: "error", error: argError });
    return;
  }
  try {
    const out = await action.handler(fleet, args || {});
    reply({ status: "succeeded", result: out });
  } catch (e) {
    reply({ status: "unknown", error: `The action started but its outcome is unknown (${e.message}).` });
  }
});
