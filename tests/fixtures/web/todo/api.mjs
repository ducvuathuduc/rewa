// node api.mjs <port>: the to-do API both apps talk to. State lives in
// memory, so every start begins with the same two items.
import { createServer } from "node:http";

const port = Number(process.argv[2]);
const items = [
  { id: "i1", text: "Mua sữa" },
  { id: "i2", text: "Gọi mẹ" },
];
let next = 3;
const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "content-type",
};

function send(res, status, value) {
  res.writeHead(status, { ...CORS, "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(value));
}

createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");
  if (req.method === "OPTIONS") {
    res.writeHead(204, CORS);
    res.end();
    return;
  }
  if (req.method === "GET" && url.pathname === "/api/health") return send(res, 200, { ok: true });
  if (req.method === "GET" && url.pathname === "/api/items") return send(res, 200, { items });
  if (req.method === "POST" && url.pathname === "/api/items") {
    let raw = "";
    req.setEncoding("utf8");
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      let body;
      try {
        body = JSON.parse(raw);
      } catch {
        body = {};
      }
      if (typeof body?.text !== "string" || body.text.trim() === "") return send(res, 400, { message: "text is required" });
      const item = { id: "i" + next++, text: body.text };
      items.push(item);
      send(res, 201, item);
    });
    return;
  }
  send(res, 404, { message: "not found" });
}).listen(port, "127.0.0.1");
