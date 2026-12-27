// The original of the HTTP tests: posts in data/posts.json, and a login.
import { createServer } from "node:http";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const FILE = "data/posts.json";
const posts = JSON.parse(readFileSync(FILE, "utf8"));
const names = new Map();
const save = () => writeFileSync(FILE, JSON.stringify(posts, null, 2) + "\n");

const isTags = (v) => Array.isArray(v) && v.every((t) => typeof t === "string");

const server = createServer((req, res) => {
  const send = (status, value, headers = {}) => {
    const body = value === undefined ? "" : JSON.stringify(value);
    res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", ...headers });
    res.end(body);
  };
  const url = new URL(req.url, "http://localhost");
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    const method = req.method === "HEAD" ? "GET" : req.method;
    const only = (...allowed) => {
      if (allowed.includes(method)) return false;
      send(405, { error: "method not allowed" }, { allow: allowed.join(", ") });
      return true;
    };
    const read = () => {
      let v;
      try {
        v = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        send(400, { error: "invalid JSON" });
        return undefined;
      }
      if (v !== null && typeof v === "object" && !Array.isArray(v)) return v;
      send(400, { error: "the body must be an object" });
      return undefined;
    };
    const check = (v) => {
      const errors = {};
      if (typeof v.title !== "string") errors.title = "must be a text";
      else if (v.title.trim() === "") errors.title = "must not be empty";
      if (v.tags !== undefined && !isTags(v.tags)) errors.tags = "must be a list of texts";
      if (Object.keys(errors).length === 0) return true;
      send(422, { errors });
      return false;
    };

    if (url.pathname === "/posts") {
      if (only("GET", "POST")) return;
      if (method === "GET") {
        const limit = url.searchParams.get("limit");
        if (limit !== null && !/^[1-9][0-9]?$/.test(limit)) return send(400, { error: "limit must be a number from 1 to 99" });
        const q = (url.searchParams.get("q") ?? "").toLowerCase();
        const found = posts.filter((p) => p.title.toLowerCase().includes(q));
        return send(200, found.slice(0, limit === null ? undefined : Number(limit)), { "x-total-count": String(found.length) });
      }
      const v = read();
      if (v === undefined || !check(v)) return;
      const post = { id: Math.max(0, ...posts.map((p) => p.id)) + 1, key: randomUUID(), title: v.title, tags: v.tags ?? [], likes: 0, createdAt: new Date().toISOString() };
      posts.push(post);
      save();
      return send(201, post, { location: `http://${req.headers.host}/posts/${post.id}` });
    }
    const id = /^\/posts\/(\d+)$/.exec(url.pathname)?.[1];
    if (id !== undefined) {
      if (only("GET", "PUT", "DELETE")) return;
      const at = posts.findIndex((p) => String(p.id) === id);
      if (at === -1) return send(404, { error: "not found" });
      if (method === "GET") return send(200, posts[at]);
      if (method === "DELETE") {
        posts.splice(at, 1);
        save();
        res.writeHead(204, { "cache-control": "no-store" });
        return res.end();
      }
      const v = read();
      if (v === undefined || !check(v)) return;
      Object.assign(posts[at], { title: v.title, tags: v.tags ?? posts[at].tags });
      save();
      return send(200, posts[at]);
    }
    if (url.pathname === "/login") {
      if (only("POST")) return;
      const v = read();
      if (v === undefined) return;
      if (typeof v.name !== "string" || v.name === "") return send(422, { errors: { name: "must be a text" } });
      const token = randomBytes(24).toString("hex");
      names.set(token, v.name);
      return send(200, { token }, { "set-cookie": [`sid=${randomBytes(16).toString("hex")}; Path=/; HttpOnly; SameSite=Lax; Max-Age=3600`, "theme=light; Path=/"] });
    }
    if (url.pathname === "/me") {
      if (only("GET")) return;
      const name = names.get((req.headers.authorization ?? "").replace(/^Bearer /, ""));
      return name === undefined ? send(401, { error: "log in first" }, { "www-authenticate": "Bearer" }) : send(200, { name });
    }
    if (url.pathname === "/old") {
      if (only("GET")) return;
      return send(301, undefined, { location: "/posts" });
    }
    return send(404, { error: "no such path" });
  });
});
server.listen(Number(process.env.PORT), "127.0.0.1", () => console.log(`listening on ${process.env.PORT}`));
