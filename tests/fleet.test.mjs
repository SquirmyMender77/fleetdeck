// Fleetdeck tests — fleet simulation actions.
// Run: node --test tests/fleet.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import {
  createFleet, tick, getFleetState, getServiceStatus, listIncidents,
  getRunbook, getBackupStatus, getFleetDiskState, restartService,
  acknowledgeIncident, runCleanup, scheduleTask,
} from "../fleet.js";

test("fleet creates 8 services, all healthy", () => {
  const fleet = createFleet(42);
  assert.equal(fleet.state.services.length, 8);
  assert.ok(fleet.state.services.every((s) => s.status === "healthy"));
  const st = getFleetState(fleet);
  assert.equal(st.ok, true);
  assert.equal(st.counts.healthy, 8);
  assert.equal(st.openIncidents, 0);
});

test("tick advances state and keeps metrics in range", () => {
  const fleet = createFleet(7);
  for (let i = 0; i < 50; i++) tick(fleet);
  assert.equal(fleet.state.tick, 50);
  for (const s of fleet.state.services) {
    assert.ok(s.cpu >= 2 && s.cpu <= 98, `${s.id} cpu ${s.cpu}`);
    assert.ok(s.memPct >= 10 && s.memPct <= 94, `${s.id} mem ${s.memPct}`);
    assert.ok(s.diskUsedPct >= 0 && s.diskUsedPct <= 98, `${s.id} disk ${s.diskUsedPct}`);
  }
});

test("getServiceStatus refuses an unknown service", () => {
  const fleet = createFleet(1);
  const out = getServiceStatus(fleet, "nope");
  assert.equal(out.ok, false);
  assert.match(out.reason, /No service named/);
  const ok = getServiceStatus(fleet, "prowlarr");
  assert.equal(ok.ok, true);
  assert.equal(ok.name, "Prowlarr");
  assert.ok(Array.isArray(ok.log));
});

test("restart takes a service down and brings it back healthy", () => {
  const fleet = createFleet(3);
  const r = restartService(fleet, "prowlarr");
  assert.equal(r.ok, true);
  assert.equal(getServiceStatus(fleet, "prowlarr").status, "down");
  tick(fleet);
  assert.equal(getServiceStatus(fleet, "prowlarr").status, "down");
  tick(fleet);
  assert.equal(getServiceStatus(fleet, "prowlarr").status, "healthy");
  // Restarting twice while restarting is refused.
  restartService(fleet, "prowlarr");
  const again = restartService(fleet, "prowlarr");
  assert.equal(again.ok, false);
});

test("restart resolves the service's open incidents", () => {
  const fleet = createFleet(99);
  // Force an incident by hand (deterministic, no waiting on RNG).
  fleet.state.incidents.push({
    id: "inc-1", serviceId: "prowlarr", severity: "warning",
    title: "Prowlarr is degraded", openedAt: new Date().toISOString(), status: "open", notes: "",
  });
  fleet.state.services.find((s) => s.id === "prowlarr").status = "degraded";
  restartService(fleet, "prowlarr");
  tick(fleet); tick(fleet);
  const inc = fleet.state.incidents.find((i) => i.id === "inc-1");
  assert.equal(inc.status, "resolved");
});

test("acknowledge works, and refuses unknown or resolved incidents", () => {
  const fleet = createFleet(5);
  fleet.state.incidents.push({
    id: "inc-9", serviceId: "jellyfin", severity: "warning",
    title: "Jellyfin is degraded", openedAt: new Date().toISOString(), status: "open", notes: "",
  });
  assert.equal(acknowledgeIncident(fleet, "inc-9").ok, true);
  assert.equal(acknowledgeIncident(fleet, "inc-9").ok, true); // ack is idempotent
  assert.equal(acknowledgeIncident(fleet, "inc-nope").ok, false);
  fleet.state.incidents.find((i) => i.id === "inc-9").status = "resolved";
  assert.equal(acknowledgeIncident(fleet, "inc-9").ok, false);
});

test("runCleanup frees disk on the media volume", () => {
  const fleet = createFleet(11);
  const before = getFleetDiskState(fleet).mediaVolume.diskUsedPct;
  const out = runCleanup(fleet);
  assert.equal(out.ok, true);
  assert.ok(out.afterPct < before);
  assert.equal(out.afterPct, getFleetDiskState(fleet).mediaVolume.diskUsedPct);
});

test("runbook answers known topics and refuses unknown ones", () => {
  const fleet = createFleet(2);
  assert.equal(getRunbook(fleet, "prowlarr").ok, true);
  assert.match(getRunbook(fleet, "prowlarr").entry, /FlareSolverr/);
  assert.equal(getRunbook(fleet, "disk").ok, true);
  assert.equal(getRunbook(fleet, "quantum").ok, false);
});

test("backup status and task scheduling", () => {
  const fleet = createFleet(4);
  const b = getBackupStatus(fleet);
  assert.equal(b.ok, true);
  assert.equal(b.verified, true);
  const t = scheduleTask(fleet, "Test the backup restore");
  assert.equal(t.ok, true);
  assert.equal(t.status, "queued");
  assert.equal(scheduleTask(fleet, "   ").ok, false);
  assert.equal(getFleetState(fleet).tasksQueued, 3);
});

test("listIncidents filters by service and status", () => {
  const fleet = createFleet(6);
  fleet.state.incidents.push(
    { id: "inc-a", serviceId: "jellyfin", severity: "warning", title: "a", openedAt: new Date().toISOString(), status: "open", notes: "" },
    { id: "inc-b", serviceId: "prowlarr", severity: "warning", title: "b", openedAt: new Date().toISOString(), status: "resolved", notes: "" },
  );
  assert.equal(listIncidents(fleet, {}).incidents.length, 2);
  assert.equal(listIncidents(fleet, { serviceId: "jellyfin" }).incidents.length, 1);
  assert.equal(listIncidents(fleet, { status: "resolved" }).incidents.length, 1);
});
