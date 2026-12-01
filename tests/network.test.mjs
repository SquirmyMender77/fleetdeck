// Fleetdeck tests — network + manifest conformance.
// Run: node --test tests/network.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { validateNetwork, validateWebsiteTools } from "../runtime/engine.js";
import { findAction } from "../site-actions.js";

const dir = dirname(fileURLToPath(import.meta.url));
const siteDir = join(dir, "..");
const load = (name) => JSON.parse(readFileSync(join(siteDir, name), "utf8"));

const registry = { findAction };

test("fleet network validates, front agent exists, all delegations resolve", () => {
  const net = load("fleet.network.json");
  assert.equal(validateNetwork(net, "steward"), true);
  assert.equal(validateWebsiteTools(net, registry), true);
  const names = net.tools.map((a) => a.name);
  assert.deepEqual(names, ["steward", "overseer", "sentinel", "patch", "doc"]);
  assert.ok(net.max_steps >= 1 && net.max_steps <= 20);
  // Every agent has instructions with a condensed anatomy.
  for (const a of net.tools) {
    assert.match(a.instructions, /Identity:/, `${a.name} missing Identity`);
    assert.match(a.instructions, /Method:/, `${a.name} missing Method`);
    assert.match(a.instructions, /Metrics:/, `${a.name} missing Metrics`);
  }
});

test("parts network validates and its website tools exist", () => {
  const net = load("parts.network.json");
  assert.equal(validateNetwork(net, "parts_advisor"), true);
  assert.equal(validateWebsiteTools(net, registry), true);
  assert.equal(net.tools.length, 1);
});

test("manifest lists both networks and matches the network files", () => {
  const manifest = load("agent-manifest.json");
  const fleet = load("fleet.network.json");
  const parts = load("parts.network.json");
  assert.equal(manifest.networks.length, 2);
  const byName = new Map(manifest.networks.map((n) => [n.name, n]));
  assert.equal(byName.get("fleet").front_man, "steward");
  assert.equal(byName.get("fleet").hocon, "./fleet.network.json");
  assert.equal(byName.get("parts").front_man, "parts_advisor");
  assert.equal(byName.get("parts").hocon, "./parts.network.json");
  // Manifest sample queries match the networks' metadata.
  assert.deepEqual(byName.get("fleet").sample_queries, fleet.metadata.sample_queries);
  assert.deepEqual(byName.get("parts").sample_queries, parts.metadata.sample_queries);
  // Router metadata present; peer policy is closed with the site as the only peer.
  assert.ok(manifest.llm_router.base_url.startsWith("https://"));
  assert.equal(manifest.peer_policy.mode, "closed");
  assert.ok(Array.isArray(manifest.allowed_peers));
  // Every action the manifest lists exists in the registry.
  for (const name of manifest.actions.agentTools) {
    assert.ok(findAction(name), `manifest lists unknown action ${name}`);
  }
});

test("links.json maps the fleet network's parts peer to a concrete URL", () => {
  const links = load("links.json");
  assert.equal(links.version, 1);
  const url = links.networks.fleet.parts;
  assert.ok(url.startsWith("https://"), "peer URL must be absolute HTTPS");
  assert.ok(url.endsWith("/parts"), "peer URL final path component must be the network name");
  // The fleet network's peer tool is exactly that URL.
  const fleet = load("fleet.network.json");
  const steward = fleet.tools.find((a) => a.name === "steward");
  assert.ok(steward.tools.includes(url), "steward must list the parts peer URL as a tool");
});

test("validateNetwork rejects bad networks", () => {
  const good = load("fleet.network.json");
  const dup = JSON.parse(JSON.stringify(good));
  dup.tools.push(JSON.parse(JSON.stringify(dup.tools[0])));
  assert.throws(() => validateNetwork(dup, "steward"), /Duplicate agent name/);
  const badFront = JSON.parse(JSON.stringify(good));
  assert.throws(() => validateNetwork(badFront, "nobody"), /not defined in the network/);
  const badCall = JSON.parse(JSON.stringify(good));
  badCall.tools[0].tools.push("ghost-agent");
  assert.throws(() => validateNetwork(badCall, "steward"), /not an agent in this network/);
  const badSite = JSON.parse(JSON.stringify(good));
  badSite.tools[0].website_tools.push("website_nope");
  assert.throws(() => validateWebsiteTools(badSite, registry), /not a registered site action/);
  assert.throws(() => validateNetwork({ tools: [] }, "steward"), /no agents/);
});
