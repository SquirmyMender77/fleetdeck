// Fleetdeck demo fleet — pure state + tick + actions.
// No DOM, no Node APIs: runs in the browser and in Node tests.
// Persistence (localStorage) is optional and guarded; in Node it is a no-op.
//
// Honest labeling: this is a DEMO fleet. Services are simulated, but the logic
// is real: the agents read this state and act on it through the same functions
// the page uses. Nothing here pretends to be a production system.

const STORAGE_KEY = "fleetdeck-fleet-v1";
const STORAGE_MAX_AGE_MS = 60 * 60 * 1000; // resume saved state if < 1h old

const SERVICE_DEFS = [
  { id: "jellyfin", name: "Jellyfin", kind: "media server", version: "10.10.7", port: 8096 },
  { id: "prowlarr", name: "Prowlarr", kind: "indexer manager", version: "2.0.3", port: 9696 },
  { id: "pihole", name: "Pi-hole", kind: "DNS + ad blocking", version: "6.0", port: 53 },
  { id: "sonarr", name: "Sonarr", kind: "TV automation", version: "4.0.14", port: 8989 },
  { id: "radarr", name: "Radarr", kind: "movie automation", version: "5.26.2", port: 7878 },
  { id: "qbittorrent", name: "qBittorrent", kind: "download client", version: "5.1.4", port: 8080 },
  { id: "uptime-kuma", name: "Uptime Kuma", kind: "monitoring", version: "2.0.0", port: 3001 },
  { id: "ollama", name: "Ollama", kind: "local AI runtime", version: "0.40.18", port: 11434 },
];

const RUNBOOK = {
  jellyfin: "Jellyfin serves your media library. If playback stalls, check that the transcode cache has free space and that the GPU is not busy with another job. A restart clears a stuck transcode session.",
  prowlarr: "Prowlarr talks to indexers through FlareSolverr. If searches fail with 500s, check FlareSolverr first — it shares a network with the VPN container, so a VPN restart can orphan it. Restarting FlareSolverr fixes that.",
  pihole: "Pi-hole is the network DNS. If devices lose DNS, check that the Pi-hole container is up and that the router still points at it. A restart takes under a minute.",
  sonarr: "Sonarr watches for new episodes. If it stops grabbing, check its connection to Prowlarr and to qBittorrent. A restart re-syncs both.",
  radarr: "Radarr watches for new movies. If it stops grabbing, check its connection to Prowlarr and to qBittorrent. A restart re-syncs both.",
  qbittorrent: "qBittorrent handles downloads. If a download stalls at 0%, check the tracker connection and whether the VPN is up. A restart clears a stuck peer list.",
  "uptime-kuma": "Uptime Kuma watches everything else. If it reports a service down, verify with the service's own status before acting — monitors can false-positive after a restart.",
  ollama: "Ollama serves local models. If it stops answering, check that only one or two models are loaded — loading too many at once starves RAM and pushes inference to the CPU, which is very slow. Restarting Ollama clears the loaded models.",
  backup: "Backups run weekly: the fleet is archived with 7z (AES-256, header encryption, 4 GB volumes) and verified before upload. A backup is only good if the verify step passed.",
  disk: "The media volume fills up over time. When it passes 90%, run a cleanup (cache prune) or add a drive. The parts advisor can recommend a drive for the volume.",
  general: "Fleet rule: diagnose from the service's own output before asserting a cause. One bulk status read beats ten small ones. Never re-send a fix that already failed twice without new evidence.",
};

// Small deterministic RNG (mulberry32) so tests are stable.
function rngFromSeed(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

export function createFleet(seed) {
  const rng = rngFromSeed(seed == null ? (Date.now() % 2147483647) : seed);
  const now = Date.now();
  const services = SERVICE_DEFS.map((d, i) => ({
    ...d,
    status: "healthy",
    cpu: 4 + Math.floor(rng() * 18),
    memPct: 18 + Math.floor(rng() * 30),
    diskUsedPct: d.id === "jellyfin" ? 90 : 42 + Math.floor(rng() * 30),
    uptimeHrs: 120 + Math.floor(rng() * 400),
    restartInTicks: 0,
    log: [
      `${new Date(now - 60000).toISOString()} ${d.name} started (v${d.version})`,
      `${new Date(now - 30000).toISOString()} ${d.name} health check passed`,
    ],
  }));
  // Jellyfin's media volume is nearly full — the realistic pressure point.
  const state = {
    version: 1,
    createdAt: now,
    tick: 0,
    seed: seed == null ? 0 : seed,
    services,
    incidents: [],
    tasks: [
      { id: "task-1", title: "Weekly backup archive + verify", status: "queued" },
      { id: "task-2", title: "Review Prowlarr indexer health", status: "queued" },
    ],
    backups: { lastOk: new Date(now - 3 * 24 * 3600 * 1000).toISOString(), nextDue: new Date(now + 4 * 24 * 3600 * 1000).toISOString(), sizeGb: 96.1, verified: true },
    nextIncident: 1,
    nextTask: 3,
  };
  return { state, rng };
}

function logLine(service, msg) {
  service.log.push(`${new Date().toISOString()} ${msg}`);
  if (service.log.length > 40) service.log = service.log.slice(-40);
}

function findService(state, id) {
  return state.services.find((s) => s.id === id) || null;
}

// Advance the simulation one step (~5s of fleet time).
export function tick(fleet) {
  const { state, rng } = fleet;
  state.tick += 1;
  for (const s of state.services) {
    if (s.restartInTicks > 0) {
      s.restartInTicks -= 1;
      if (s.restartInTicks === 0) {
        s.status = "healthy";
        s.cpu = 3 + Math.floor(rng() * 8);
        s.uptimeHrs = 0;
        logLine(s, `${s.name} is back up after restart`);
        for (const inc of state.incidents) {
          if (inc.serviceId === s.id && inc.status !== "resolved") {
            inc.status = "resolved";
            inc.notes = (inc.notes || "") + " Resolved by restart.";
          }
        }
      }
      continue;
    }
    // Random walk on metrics.
    s.cpu = clamp(s.cpu + Math.floor(rng() * 7) - 3, 2, 96);
    s.memPct = clamp(s.memPct + Math.floor(rng() * 5) - 2, 10, 94);
    if (s.id === "jellyfin") s.diskUsedPct = clamp(s.diskUsedPct + (rng() < 0.3 ? 1 : 0), 0, 98);
    s.uptimeHrs += 5 / 3600;
    // Occasionally a healthy service degrades and opens an incident.
    if (s.status === "healthy" && rng() < 0.02) {
      s.status = "degraded";
      s.cpu = clamp(s.cpu + 35, 40, 98);
      const id = `inc-${state.nextIncident++}`;
      const title = `${s.name} is degraded: high CPU and slow responses`;
      state.incidents.push({
        id, serviceId: s.id, severity: "warning", title,
        openedAt: new Date().toISOString(), status: "open", notes: "",
      });
      logLine(s, `WARNING ${title}`);
    } else if (s.status === "degraded" && rng() < 0.08) {
      // Self-heals sometimes.
      s.status = "healthy";
      s.cpu = clamp(s.cpu - 30, 5, 40);
      logLine(s, `${s.name} recovered on its own`);
      for (const inc of state.incidents) {
        if (inc.serviceId === s.id && inc.status === "open") {
          inc.status = "resolved";
          inc.notes = (inc.notes || "") + " Self-healed.";
        }
      }
    }
  }
  return state;
}

// ---- Actions (the site's own functions; the actions module wraps these) ----

export function getFleetState(fleet) {
  const { state } = fleet;
  const byStatus = { healthy: 0, degraded: 0, down: 0 };
  for (const s of state.services) byStatus[s.status] = (byStatus[s.status] || 0) + 1;
  return {
    ok: true,
    tick: state.tick,
    services: state.services.map((s) => ({
      id: s.id, name: s.name, kind: s.kind, status: s.status,
      cpu: s.cpu, memPct: s.memPct, diskUsedPct: s.diskUsedPct,
      uptimeHrs: Math.round(s.uptimeHrs * 10) / 10, port: s.port,
    })),
    counts: byStatus,
    openIncidents: state.incidents.filter((i) => i.status === "open" || i.status === "acknowledged").length,
    tasksQueued: state.tasks.filter((t) => t.status === "queued").length,
  };
}

export function getServiceStatus(fleet, id) {
  const s = findService(fleet.state, id);
  if (!s) return { ok: false, reason: `No service named '${id}'. Known services: ${fleet.state.services.map((x) => x.id).join(", ")}.` };
  return {
    ok: true,
    id: s.id, name: s.name, kind: s.kind, version: s.version, port: s.port,
    status: s.status, cpu: s.cpu, memPct: s.memPct, diskUsedPct: s.diskUsedPct,
    uptimeHrs: Math.round(s.uptimeHrs * 10) / 10,
    log: s.log.slice(-8),
    openIncidents: fleet.state.incidents.filter((i) => i.serviceId === s.id && i.status !== "resolved"),
  };
}

export function listIncidents(fleet, filter) {
  let list = fleet.state.incidents;
  if (filter && filter.serviceId) list = list.filter((i) => i.serviceId === filter.serviceId);
  if (filter && filter.status) list = list.filter((i) => i.status === filter.status);
  return { ok: true, incidents: list.slice().reverse() };
}

export function getRunbook(fleet, topic) {
  const key = (topic || "").toLowerCase().trim();
  const hit = Object.keys(RUNBOOK).find((k) => key.includes(k) || k.includes(key));
  if (!hit && key) return { ok: false, reason: `No runbook entry for '${topic}'. Try a service name (jellyfin, prowlarr, pihole, ollama), 'backup', 'disk', or 'general'.` };
  return { ok: true, topic: hit || "general", entry: RUNBOOK[hit || "general"] };
}

export function getBackupStatus(fleet) {
  return { ok: true, ...fleet.state.backups };
}

export function getFleetDiskState(fleet) {
  return {
    ok: true,
    volumes: fleet.state.services
      .filter((s) => s.id === "jellyfin" || s.id === "ollama")
      .map((s) => ({ service: s.name, diskUsedPct: s.diskUsedPct })),
    mediaVolume: { name: "Media (D:)", diskUsedPct: findService(fleet.state, "jellyfin").diskUsedPct, note: "Media library + games; the volume that fills up first." },
  };
}

export function restartService(fleet, id) {
  const s = findService(fleet.state, id);
  if (!s) return { ok: false, reason: `No service named '${id}'. Known services: ${fleet.state.services.map((x) => x.id).join(", ")}.` };
  if (s.restartInTicks > 0) return { ok: false, reason: `${s.name} is already restarting.` };
  s.status = "down";
  s.restartInTicks = 2;
  logLine(s, `${s.name} restarting (requested by the crew)`);
  return { ok: true, service: s.id, status: "down", note: `${s.name} is restarting and will be back up healthy shortly.` };
}

export function acknowledgeIncident(fleet, id) {
  const inc = fleet.state.incidents.find((i) => i.id === id);
  if (!inc) return { ok: false, reason: `No incident '${id}'. List open incidents first.` };
  if (inc.status === "resolved") return { ok: false, reason: `Incident ${id} is already resolved.` };
  inc.status = "acknowledged";
  return { ok: true, incident: inc.id, status: "acknowledged" };
}

export function runCleanup(fleet) {
  const j = findService(fleet.state, "jellyfin");
  const before = j.diskUsedPct;
  j.diskUsedPct = clamp(j.diskUsedPct - 4, 0, 98);
  logLine(j, `Cache cleanup freed ${before - j.diskUsedPct}% on the media volume`);
  return { ok: true, volume: "Media (D:)", beforePct: before, afterPct: j.diskUsedPct };
}

export function scheduleTask(fleet, title) {
  const t = (title || "").trim();
  if (!t) return { ok: false, reason: "Give the maintenance task a title." };
  const id = `task-${fleet.state.nextTask++}`;
  fleet.state.tasks.push({ id, title: t, status: "queued" });
  return { ok: true, task: id, title: t, status: "queued" };
}

// ---- Persistence (browser only; no-op in Node) ----

export function saveFleet(fleet) {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(fleet.state));
  } catch (_) { /* storage unavailable; the fleet just won't persist */ }
}

export function loadFleetOrCreate(seed) {
  try {
    if (typeof localStorage !== "undefined") {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const saved = JSON.parse(raw);
        if (saved && saved.version === 1 && Date.now() - saved.createdAt < STORAGE_MAX_AGE_MS) {
          return { state: saved, rng: rngFromSeed(saved.seed || 1) };
        }
      }
    }
  } catch (_) { /* corrupted save; fall through to a fresh fleet */ }
  return createFleet(seed);
}
