// Numbers and letters in paths, queries and bodies. BUG lists the mistakes of a port.
import { createServer } from "node:http";

const { PORT, BUG = "" } = process.env;
const bug = (name) => BUG.split(" ").includes(name);
// As a language does it that has one capital letter for each small one.
const upper = (text) => (bug("upper") ? text.replace(/./gu, (c) => (c.toUpperCase().length === c.length ? c.toUpperCase() : c)) : text.toUpperCase());
const trim = (text) => (bug("trim") ? text.replace(/[\u0085\u2028\ufeff]/g, "") : text);
// As a language does it whose numbers have 32 bits, reads ٣ as 3, or stops at the first digit.
const number = (text) => {
  const t = bug("arabic") ? text.replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660)) : text;
  return bug("parse") ? parseInt(t, 10) : Number(t);
};
const bits = (n) => (bug("bits") ? n | 0 : n);
const shown = (n) => (Number.isFinite(n) ? bits(n) : String(n));

createServer((req, res) => {
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    const raw = Buffer.concat(chunks).toString("utf8");
    const { pathname, searchParams } = new URL(req.url, "http://localhost");
    const send = (status, value) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(value));
    };
    try {
    let m;
    if (req.method === "GET" && (m = /^\/bytes\/([^/]+)$/.exec(pathname))) {
      const id = decodeURIComponent(m[1]);
      return send(200, { n: shown(number(id)), text: upper(trim(id)) });
    }
    if (req.method === "GET" && pathname === "/drip") {
      const delay = searchParams.get("delay") ?? "0";
      const name = searchParams.get("name") ?? "";
      return send(200, { delay: shown(number(delay)), name: upper(trim(name)) });
    }
    if (req.method === "GET" && (m = /^\/users\/([^/]+)$/.exec(pathname))) {
      const id = trim(decodeURIComponent(m[1]));
      return send(200, { id, upper: upper(id), size: id.length });
    }
    if (req.method === "POST" && pathname === "/notes") {
      let body;
      const text = bug("arabic") ? raw.replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660)) : raw;
      try {
        body = JSON.parse(text);
      } catch {
        return send(400, { error: "no JSON" });
      }
      const title = typeof body.title === "string" ? body.title : "";
      const count = typeof body.count === "number" ? body.count : 0;
      return send(201, { title: upper(trim(title)), count: bits(count) + 1 });
    }
    if (req.method === "POST" && pathname === "/text") {
      const found = /-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(raw)?.[0];
      const n = found === undefined ? 0 : number(found);
      return send(200, { text: raw, upper: upper(trim(raw)), number: Number.isFinite(n) ? n + 1 : "huge" });
    }
    if (req.method === "POST" && pathname === "/form") {
      const form = new URLSearchParams(raw);
      return send(200, { name: upper(trim(form.get("name") ?? "")), count: shown(number(form.get("count") ?? "0")) });
    }
    send(404, { error: "not found" });
    } catch {
      send(500, { error: "internal error" });
    }
  });
}).listen(Number(PORT), "127.0.0.1");
