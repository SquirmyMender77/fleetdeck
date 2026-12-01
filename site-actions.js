// Fleetdeck site actions — the registry the runtime offers to agents as
// website_* tools. Each action wraps a function on the page's fleet (App.page).
// Effect: "read" runs without a dialog; "write" and "irreversible" open the
// runtime's confirmation dialog first. The runtime, not the model, owns
// confirmation. A handler that refuses returns {ok:false, reason} and changes
// nothing; a thrown error is reported to the agent as "unknown outcome".
//
// This module is shared by the main page and the bridge (bridge-actions.js
// imports only the read actions it shares with peer callers).

import {
  getFleetState, getServiceStatus, listIncidents, getRunbook,
  getBackupStatus, getFleetDiskState, restartService,
  acknowledgeIncident, runCleanup, scheduleTask,
} from "./fleet.js";

export const ACTIONS = [
  {
    name: "get_fleet_state",
    effect: "read",
    description: "Read the whole fleet: every service with status, CPU, memory, disk and uptime, plus counts of healthy/degraded/down services, open incidents and queued tasks.",
    parameters: { type: "object", properties: {}, required: [] },
    handler: (fleet) => getFleetState(fleet),
  },
  {
    name: "get_service_status",
    effect: "read",
    description: "Read one service in detail: status, metrics, version, port, recent log lines and its open incidents. Use the service id (jellyfin, prowlarr, pihole, sonarr, radarr, qbittorrent, uptime-kuma, ollama).",
    parameters: {
      type: "object",
      properties: { service: { type: "string", description: "The service id, e.g. jellyfin." } },
      required: ["service"],
    },
    handler: (fleet, args) => getServiceStatus(fleet, args.service),
  },
  {
    name: "list_incidents",
    effect: "read",
    description: "List incidents, newest first. Optionally filter by service id or status (open, acknowledged, resolved).",
    parameters: {
      type: "object",
      properties: {
        service: { type: "string", description: "Optional service id to filter by." },
        status: { type: "string", description: "Optional status to filter by: open, acknowledged, resolved." },
      },
      required: [],
    },
    handler: (fleet, args) => listIncidents(fleet, { serviceId: args.service, status: args.status }),
  },
  {
    name: "get_runbook",
    effect: "read",
    description: "Read the runbook entry for a service or topic (jellyfin, prowlarr, pihole, ollama, backup, disk, general). It explains the usual causes and the safe fix.",
    parameters: {
      type: "object",
      properties: { topic: { type: "string", description: "Service id or topic, e.g. prowlarr." } },
      required: ["topic"],
    },
    handler: (fleet, args) => getRunbook(fleet, args.topic),
  },
  {
    name: "get_backup_status",
    effect: "read",
    description: "Read the backup status: last verified backup, next due, size.",
    parameters: { type: "object", properties: {}, required: [] },
    handler: (fleet) => getBackupStatus(fleet),
  },
  {
    name: "get_fleet_disk_state",
    effect: "read",
    description: "Read disk usage per volume, including the media volume that fills up first. Shared with peer sites.",
    parameters: { type: "object", properties: {}, required: [] },
    handler: (fleet) => getFleetDiskState(fleet),
  },
  {
    name: "restart_service",
    effect: "irreversible",
    description: "Restart a service. It goes down and comes back up healthy shortly; its open incidents resolve. The visitor confirms first.",
    parameters: {
      type: "object",
      properties: { service: { type: "string", description: "The service id to restart, e.g. prowlarr." } },
      required: ["service"],
    },
    handler: (fleet, args) => restartService(fleet, args.service),
  },
  {
    name: "acknowledge_incident",
    effect: "write",
    description: "Acknowledge an open incident so the crew knows someone is on it. The visitor confirms first.",
    parameters: {
      type: "object",
      properties: { incident: { type: "string", description: "The incident id, e.g. inc-1." } },
      required: ["incident"],
    },
    handler: (fleet, args) => acknowledgeIncident(fleet, args.incident),
  },
  {
    name: "run_cleanup",
    effect: "write",
    description: "Run a cache cleanup on the media volume to free disk space. The visitor confirms first.",
    parameters: { type: "object", properties: {}, required: [] },
    handler: (fleet) => runCleanup(fleet),
  },
  {
    name: "schedule_task",
    effect: "write",
    description: "Queue a maintenance task for the crew (a short title). The visitor confirms first.",
    parameters: {
      type: "object",
      properties: { title: { type: "string", description: "Short title, e.g. 'Weekly backup archive + verify'." } },
      required: ["title"],
    },
    handler: (fleet, args) => scheduleTask(fleet, args.title),
  },
];

// The reads a peer site may call through the bridge. Writes never leave this site.
export const BRIDGE_SHARED_ACTIONS = [
  "get_fleet_state",
  "get_service_status",
  "list_incidents",
  "get_runbook",
  "get_backup_status",
  "get_fleet_disk_state",
];

export function findAction(name) {
  return ACTIONS.find((a) => a.name === name) || null;
}

// Validate arguments against the action's JSON Schema (required + types).
// Returns null when valid, otherwise a human-readable reason.
export function validateArgs(action, args) {
  const a = args && typeof args === "object" ? args : {};
  for (const req of action.parameters.required || []) {
    if (a[req] === undefined || a[req] === null || a[req] === "") {
      return `Missing required argument '${req}'.`;
    }
  }
  for (const [key, schema] of Object.entries(action.parameters.properties || {})) {
    if (a[key] === undefined) continue;
    if (schema.type === "string" && typeof a[key] !== "string") return `Argument '${key}' must be a string.`;
    if (schema.type === "number" && typeof a[key] !== "number") return `Argument '${key}' must be a number.`;
    if (schema.type === "integer" && !Number.isInteger(a[key])) return `Argument '${key}' must be an integer.`;
    if (schema.type === "boolean" && typeof a[key] !== "boolean") return `Argument '${key}' must be a boolean.`;
  }
  return null;
}
