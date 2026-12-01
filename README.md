# Fleetdeck

Fleetdeck is a home server fleet you can talk to. It is a single web page where a crew of five agents runs a demo fleet of eight home-lab services: you type a request, Steward hands it to the right agent, and the agent reports back what it found or did.

## The crew

- **Steward**: takes your message, assigns the work, and reports the result.
- **Overseer**: runs diagnostics and commands on the fleet machines.
- **Sentinel**: watches service health and reports what is broken.
- **Patch**: applies fixes, with a backup first.
- **Doc**: explains what is wrong and what was done.

## The demo fleet

The live page runs a demo fleet of eight services, including Jellyfin, Prowlarr, qBittorrent, Radarr, Sonarr, Uptime Kuma, and Ollama, with real health numbers, open incidents, a task queue, and backups. The fleet is simulated; the logic that reads it, routes work, and reports results is real. A second page, Parts, is a hardware advisor for the fleet: it matches a need to a parts catalog and the fleet's real disk numbers.

## Try it

Live: https://squirmymender77.github.io/fleetdeck/

No account, no key, and no server needed. The chat model runs in your browser (WebLLM, Qwen2.5-1.5B) when WebGPU is available. You can also bring your own OpenRouter key or point it at a local Ollama server.

## Run it locally

```
node serve.mjs [port]
```

Default port is 8080. `serve.mjs` is a small static server in this repo; any static file server works too.

## Tests

```
node --test tests/*.test.mjs
```

## Built for

The Cognizant Open Agentic Web Challenge (https://cognizant-agenticweb.devpost.com/rules). The project page stays public and free through judging.
