// The original for what only many requests, or odd ones, show: notes that can
// be sorted by any field, a slow report, and errors that end nothing.
import { createServer } from "node:http";

const notes = [{ id: 1, title: "pear", stars: 3 }, { id: 2, title: "apple", stars: 1 }, { id: 3, title: "fig", stars: 2 }];
const by = (field) => (a, b) => (a[field] > b[field] ? 1 : a[field] < b[field] ? -1 : 0);

const answer = (req, url, body) => {
  if (url.pathname === "/") return [200, { ok: true }];
  if (url.pathname === "/slow") return [200, { done: true }, 300];
  if (url.pathname === "/notes" && req.method === "GET") {
    const sort = url.searchParams.get("sort");
    if (sort !== null && !Object.hasOwn(notes[0], sort)) throw new Error(`no field ${sort}`);
    return [200, sort === null ? notes : [...notes].sort(by(sort))];
  }
  if (url.pathname === "/notes" && req.method === "POST") {
    if (typeof body.title !== "string") return [422, { error: "title must be a text" }];
    const note = { id: notes.length + 1, title: body.title, stars: Object.hasOwn(body, "stars") ? body.stars : 0 };
    notes.push(note);
    return [201, note];
  }
  const note = notes.find((n) => url.pathname === `/notes/${n.id}`);
  return note === undefined || req.method !== "GET" ? [404, { error: "not found" }] : [200, note];
};

createServer((req, res) => {
  let text = "";
  req.on("data", (d) => (text += d)).on("end", () => {
    let said;
    try {
      let body = {};
      try {
        body = Object(text === "" ? {} : JSON.parse(text));
      } catch {
        said = [400, { error: "invalid JSON" }];
      }
      said ??= answer(req, new URL(req.url.startsWith("http:") ? req.url : `http://localhost${req.url}`), body);
    } catch {
      said = [500, { error: "internal error" }];
    }
    const [status, value, wait = 0] = said;
    setTimeout(() => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(value)), wait);
  });
}).listen(Number(process.env.PORT), "127.0.0.1");
