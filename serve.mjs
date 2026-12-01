// Fleetdeck local dev server — my own tiny static server.
// Serves the site/ folder and sends Access-Control-Allow-Origin: * on the
// public agent artifacts (agent-manifest.json, *.network.json, links.json,
// .well-known/*), so other agent sites can fetch them — the same header
// GitHub Pages sends. Usage: node serve.mjs [port]  (default 8080)
import http from "node:http";
import { readFile } from "node:fs/promises";
import { join, extname, normalize, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const port = Number(process.argv[2] || 8080);

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
};

const PUBLIC_ARTIFACTS = /(\/agent-manifest\.json$|\.network\.json$|\/links\.json$|\/\.well-known\/)/;

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://127.0.0.1:${port}`);
    let path = decodeURIComponent(url.pathname);
    if (path.endsWith("/")) path += "index.html";
    const file = normalize(join(root, path));
    if (!file.startsWith(root)) {
      res.writeHead(403); res.end("Forbidden"); return;
    }
    if (PUBLIC_ARTIFACTS.test(path)) {
      res.setHeader("Access-Control-Allow-Origin", "*");
    }
    const data = await readFile(file);
    res.writeHead(200, { "Content-Type": TYPES[extname(file)] || "application/octet-stream" });
    res.end(data);
  } catch (e) {
    if (e.code === "ENOENT") {
      res.writeHead(404, { "Content-Type": "text/plain" });
      res.end("Not found");
    } else {
      res.writeHead(500, { "Content-Type": "text/plain" });
      res.end(String(e.message || e));
    }
  }
});

server.listen(port, "127.0.0.1", () => {
  console.log(`Fleetdeck dev server: http://127.0.0.1:${port}/`);
  console.log(`Public artifacts served with Access-Control-Allow-Origin: *`);
});
