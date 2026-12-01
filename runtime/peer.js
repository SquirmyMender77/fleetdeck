// Fleetdeck runtime — peer network resolution + consent.
// A peer network is identified by a URL whose final path component is the
// network name. The caller fetches agent-manifest.json from the site base,
// selects the entry whose name exactly matches, fetches the network
// definition, and validates it before execution. The peer runs in the
// caller's browser, on the caller's router and key. The peer never receives
// the key and cannot change the caller's router.

import { validateNetwork } from "./engine.js";

// Split a peer URL into {base, name}: base is the site base (origin + path up
// to the last segment), name is the final path component.
export function splitPeerUrl(peerUrl) {
  const u = new URL(peerUrl);
  const parts = u.pathname.split("/").filter(Boolean);
  if (!parts.length) throw new Error(`Peer URL '${peerUrl}' has no network name.`);
  const name = parts[parts.length - 1];
  const basePath = "/" + parts.slice(0, -1).join("/");
  const base = u.origin + (basePath === "/" ? "" : basePath);
  return { base, name, origin: u.origin };
}

// Resolve + fetch + validate a peer network. `fetchFn` defaults to fetch.
// Returns {network, manifest, base, name}. Throws a clear Error on any failure.
export async function resolvePeerNetwork(peerUrl, fetchFn) {
  const f = fetchFn || fetch;
  const { base, name, origin } = splitPeerUrl(peerUrl);
  let manifestRes;
  try {
    manifestRes = await f(base + "/agent-manifest.json");
  } catch (e) {
    throw new Error(`Could not reach the peer site at ${base} (${e.message}).`);
  }
  if (!manifestRes.ok) {
    throw new Error(`Peer site ${base} returned HTTP ${manifestRes.status} for agent-manifest.json.`);
  }
  let manifest;
  try { manifest = await manifestRes.json(); } catch (_) {
    throw new Error(`Peer site ${base} returned an agent-manifest.json that is not valid JSON.`);
  }
  const entry = (manifest.networks || []).find((n) => n.name === name);
  if (!entry) {
    throw new Error(`Peer site ${base} publishes no network named '${name}'.`);
  }
  const hoconUrl = new URL(entry.hocon, base + "/").toString();
  let netRes;
  try {
    netRes = await f(hoconUrl);
  } catch (e) {
    throw new Error(`Could not fetch the peer network definition at ${hoconUrl} (${e.message}).`);
  }
  if (!netRes.ok) {
    throw new Error(`Peer network definition at ${hoconUrl} returned HTTP ${netRes.status}.`);
  }
  let network;
  try { network = await netRes.json(); } catch (_) {
    throw new Error(`Peer network definition at ${hoconUrl} is not valid JSON.`);
  }
  validateNetwork(network, entry.front_man);
  return { network, manifest, base, name, origin, frontAgent: entry.front_man };
}

// Is this peer origin the same as the page origin? Same-origin peers need no
// consent card; cross-origin peers always get one first.
export function isSameOrigin(peerUrl) {
  try {
    return new URL(peerUrl).origin === window.location.origin;
  } catch (_) {
    return false;
  }
}
