// One small server with the ways of real ones: slow to start, loud, forking,
// deaf to SIGTERM, on IPv6 only. MODE picks the way; the answers stay the same.
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { brotliCompressSync, gzipSync } from "node:zlib";

const { PORT, MODE = "", KEY } = process.env;
if (MODE === "fork" && process.argv[2] !== "child") {
  spawn(process.execPath, [process.argv[1], "child"], { detached: true, stdio: "ignore", env: process.env }).unref();
  process.exit(0);
}
if (MODE === "broken") throw new Error("the settings file is missing");
if (MODE === "stubborn") process.on("SIGTERM", () => {});
const noise = "a line of a log that nobody reads ".repeat(30_000);
const loud = () => MODE === "loud" && console.log(noise);

const large = Array.from({ length: 60_000 }, (_, i) => ({ id: i, text: `row ${i} of a long list with some words`, even: i % 2 === 0 }));
const json = { "Content-Type": "application/json" };
const packed = MODE === "plain" ? (b) => b : gzipSync;

const routes = {
  "GET /": (res) => res.end("up"),
  "GET /gzip": (res) => res.writeHead(200, { ...json, ...(MODE === "plain" ? {} : { "Content-Encoding": "gzip" }) }).end(packed(Buffer.from('{"packed":true}'))),
  "GET /brotli": (res) => res.writeHead(200, { "Content-Type": "text/plain", "Content-Encoding": "br" }).end(brotliCompressSync("brotli text")),
  "GET /chunks": (res) => {
    res.writeHead(200, json);
    res.write('{"parts":');
    setTimeout(() => res.end("[1,2,3]}"), 30);
  },
  // Two rows a second, as from a slow query.
  "GET /rows": (res) => {
    res.writeHead(200, json);
    let n = 0;
    const timer = setInterval(() => {
      res.write(`${n === 0 ? "[" : ","}{"row":${++n}}`);
      if (n < 4) return;
      clearInterval(timer);
      res.end("]");
    }, 500);
  },
  "GET /empty": (res) => res.writeHead(204).end(),
  "GET /same": (res) => res.writeHead(304, { ETag: '"v1"' }).end(),
  "GET /large": (res) => res.writeHead(200, json).end(JSON.stringify(MODE === "short" ? large.slice(0, -1) : large)),
  "GET /cookies": (res) => res.writeHead(200, { "Set-Cookie": ["a=1; Path=/", "b=2; Path=/; HttpOnly", "c=3; Max-Age=60"] }).end("three cookies"),
  "GET /away": (res) => res.writeHead(302, { Location: `http://localhost:${PORT}/text` }).end(),
  "GET /links": (res) => res.writeHead(200, json).end(JSON.stringify({ self: `http://127.0.0.1:${PORT}/links`, next: `http://localhost:${PORT}/links?page=2` })),
  "GET /text": (res) => {
    res.writeHead(200, { "Content-Type": "text/plain" }).end("one\ntwo\nthree\n");
    if (MODE === "late")
      setTimeout(() => {
        throw new Error("the job in the background failed");
      }, Number(process.env.LATE_MS ?? 20));
  },
  "HEAD /text": (res) => res.writeHead(200, { "Content-Type": "text/plain", "Content-Length": "14" }).end(),
  "GET /bytes": (res) => res.writeHead(200, { "Content-Type": "application/octet-stream" }).end(Buffer.from([0, 1, 2, 254, 255])),
  "GET /events": (res) => {
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.write("data: 1\n\n");
  },
  "GET /never": () => {},
  "GET /crash": () => process.exit(7),
};

let stall = MODE === "stall" ? 3_300 : 0;
const server = createServer(async (req, res) => {
  loud();
  req.resume();
  const route = routes[`${req.method} ${req.url}`];
  // A key that every request needs. Port "open" forgets to look at it.
  if (KEY !== undefined && MODE !== "open" && req.url !== "/" && req.headers["x-service-key"] !== KEY) return void res.writeHead(401, json).end('{"error":"the key is missing"}');
  // One long pause, as on a computer that is busy with something else.
  if (req.url === "/text" && stall > 0) await new Promise((done) => setTimeout(done, stall));
  if (req.url === "/text") stall = 0;
  if (route === undefined) res.writeHead(404, json).end('{"error":"not found"}');
  else route(res);
});
server.on("upgrade", (_, socket) => socket.end("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\nhello"));
const host = MODE === "v6" ? "::1" : MODE === "v4" ? "127.0.0.1" : undefined;
loud();
if (MODE === "silent") {
  console.log("starting, please wait");
  setInterval(() => {}, 1_000);
} else setTimeout(() => server.listen(Number(PORT), host), MODE === "slow" ? 1_500 : 0);
