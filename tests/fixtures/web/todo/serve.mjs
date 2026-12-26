// node serve.mjs <dir> <port>: a static server for one app folder of this
// fixture, with an SPA fallback to index.html. /config.js tells the page
// where the API is (API_URL).
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { dirname, extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, process.argv[2] ?? "source");
const port = Number(process.argv[3]);
const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
};

createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");
  if (url.pathname === "/config.js") {
    res.writeHead(200, { "content-type": TYPES[".js"], "cache-control": "no-store" });
    res.end(`window.API = ${JSON.stringify(process.env.API_URL ?? "")};`);
    return;
  }
  let file = resolve(root, "." + decodeURIComponent(url.pathname));
  if (file !== root && !file.startsWith(root + sep)) file = join(root, "index.html");
  let body;
  try {
    body = await readFile(file);
  } catch {
    file = join(root, "index.html");
    body = await readFile(file);
  }
  res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream", "cache-control": "no-store" });
  res.end(body);
}).listen(port, "127.0.0.1");
