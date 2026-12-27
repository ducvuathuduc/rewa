// Notes with dates, a signed login and photos. BUG lists the mistakes of a
// port; without any both sides are this program. CLOCK=seconds keeps whole
// seconds, as many databases do.
import { createHmac, randomUUID } from "node:crypto";
import { createServer } from "node:http";

const { PORT, BUG = "", CLOCK = "" } = process.env;
const bug = (name) => BUG.split(" ").includes(name);
const now = () => (CLOCK === "seconds" ? new Date().toISOString().slice(0, 19).replace("T", " ") : new Date().toISOString());
const sign = (name) => `${name}.${createHmac("sha256", "secret").update(name).digest("hex")}`;

const notes = new Map();
const over = new Set();
let last = 0;

class Refused extends Error {
  constructor(status, error) {
    super(error);
    this.status = status;
  }
}

function user(req) {
  const token = (req.headers.authorization ?? "").replace("Bearer ", "");
  const name = token.split(".")[0];
  if (name === "" || (token !== sign(name) && !bug("unsigned")) || over.has(token)) throw new Refused(401, "log in first");
  return { name, token };
}

function checked(v, note = {}) {
  const { title = note.title, stars = note.stars ?? 0 } = v;
  if (typeof title !== "string" || title.trim() === "") throw new Refused(422, "title is missing");
  const size = bug("bytes") ? Buffer.byteLength(title) : title.length;
  if (size > 120 && !bug("long")) throw new Refused(422, "title is longer than 120 letters");
  if (typeof stars !== "number") throw new Refused(422, "stars is no number");
  if (stars > 1e15 && !bug("huge")) throw new Error("the database takes no such number");
  return { ...note, title: title.trim(), stars };
}

const found = (id) => notes.get(id) ?? (() => { throw new Refused(404, "no such note"); })();
/** Notes of one title come in the order of their ids: another one in every run. */
const sorted = () => [...notes.values()].sort((a, b) => (a.title + a.id < b.title + b.id ? -1 : 1));

const ROUTES = {
  "POST /login": ({ body }) => [200, { token: sign(String(body().name)) }],
  "GET /me": ({ req }) => [200, { name: user(req).name }],
  "POST /logout": ({ req }) => {
    const { token } = user(req);
    if (!bug("logout")) over.add(token);
    return [204];
  },
  "GET /notes": () => [200, sorted()],
  "POST /notes": ({ body }) => {
    const id = bug("upper") ? randomUUID().toUpperCase() : randomUUID();
    const at = now();
    const note = { id, number: bug("count") ? notes.size + 1 : ++last, ...checked(body()), createdAt: at, updatedAt: at };
    notes.set(id, note);
    return [201, note];
  },
  "PATCH /notes/*": ({ id, body }) => {
    const note = { ...checked(body(), found(id)), ...(bug("touch") ? {} : { updatedAt: now() }), ...(bug("renew") ? { createdAt: now() } : {}) };
    notes.set(id, note);
    return [200, note];
  },
  "DELETE /notes/*": ({ id }) => {
    found(id);
    notes.delete(id);
    return [204];
  },
  "PUT /notes/*/photo": ({ id, raw }) => {
    found(id);
    if (raw.length === 0 && !bug("photo")) throw new Refused(400, "the photo is empty");
    return [200, { bytes: raw.length }];
  },
  // The lines of the notes come out of a hash map: in another order each time.
  "GET /report": () => [200, `Notes at ${now()}\n${notes.size + (bug("report") ? 1 : 0)} in all\n${[...notes.values()].map((n) => `${n.title}: ${n.stars}\n`).sort(() => Math.random() - 0.5).join("")}`],
};

createServer((req, res) => {
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    const raw = Buffer.concat(chunks);
    const { pathname } = new URL(req.url, "http://localhost");
    const id = /^\/notes\/([^/]+)/.exec(pathname)?.[1];
    const route = ROUTES[`${req.method === "HEAD" ? "GET" : req.method} ${id === undefined ? pathname : pathname.replace(id, "*")}`];
    const body = () => {
      try {
        return JSON.parse(raw.toString("utf8")) ?? {};
      } catch {
        throw new Refused(400, "no JSON");
      }
    };
    let status, value;
    try {
      [status, value] = route === undefined ? [404, { error: "not found" }] : route({ req, id, raw, body });
    } catch (e) {
      [status, value] = [e.status ?? 500, { error: e.status === undefined ? "internal error" : e.message }];
    }
    res.writeHead(status, { "content-type": typeof value === "string" ? "text/plain" : "application/json" });
    res.end(value === undefined ? "" : typeof value === "string" ? value : JSON.stringify(value));
  });
}).listen(Number(PORT), "127.0.0.1");
