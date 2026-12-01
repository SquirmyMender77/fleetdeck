// Fleetdeck tests — peer network resolution (spec section 3.2).
// Uses a mock fetch serving the real site files from disk, so the test is
// deterministic and needs no server.
// Run: node --test tests/peer.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { resolvePeerNetwork, splitPeerUrl, isSameOrigin } from "../runtime/peer.js";

const dir = dirname(fileURLToPath(import.meta.url));
const siteDir = join(dir, "..");

function diskFetch(base) {
  return async (url) => {
    const u = new URL(url);
    const path = u.pathname.replace(/^\/+/, "");
    const file = join(siteDir, path);
    try {
      const text = readFileSync(file, "utf8");
      return { ok: true, status: 200, json: async () => JSON.parse(text) };
    } catch (_) {
      return { ok: false, status: 404, json: async () => ({}) };
    }
  };
}

test("splitPeerUrl separates base and network name", () => {
  assert.deepEqual(splitPeerUrl("https://example.com/fleetdeck/parts"), {
    base: "https://example.com/fleetdeck", name: "parts", origin: "https://example.com",
  });
  assert.deepEqual(splitPeerUrl("https://example.com/parts"), {
    base: "https://example.com", name: "parts", origin: "https://example.com",
  });
  assert.throws(() => splitPeerUrl("https://example.com/"), /no network name/);
});

test("resolvePeerNetwork loads the parts network from the manifest", async () => {
  const peer = await resolvePeerNetwork("https://fleetdeck.example/parts", diskFetch());
  assert.equal(peer.name, "parts");
  assert.equal(peer.frontAgent, "parts_advisor");
  assert.equal(peer.network.tools[0].name, "parts_advisor");
});

test("resolvePeerNetwork loads the fleet network too", async () => {
  const peer = await resolvePeerNetwork("https://fleetdeck.example/fleet", diskFetch());
  assert.equal(peer.name, "fleet");
  assert.equal(peer.frontAgent, "steward");
  assert.equal(peer.network.tools.length, 5);
});

test("resolvePeerNetwork fails (never substitutes) when the name is missing", async () => {
  await assert.rejects(
    () => resolvePeerNetwork("https://fleetdeck.example/nope", diskFetch()),
    /publishes no network named 'nope'/
  );
});

test("resolvePeerNetwork fails when the manifest is missing", async () => {
  const fetch404 = async () => ({ ok: false, status: 404, json: async () => ({}) });
  await assert.rejects(
    () => resolvePeerNetwork("https://gone.example/parts", fetch404),
    /returned HTTP 404/
  );
});
