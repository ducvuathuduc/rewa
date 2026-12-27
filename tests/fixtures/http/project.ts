// The posts server of this folder and its port in Python as one project, for
// the tests of `rewa http`.

import { cpSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Copies the fixture into `dir` once and writes the configuration; `bug` is the mistake of the port. */
export function postsProject(dir: string, python: string, bug = "", more: object = {}): string {
  if (!existsSync(dir)) cpSync(join(__dirname, "posts"), dir, { recursive: true });
  const config = join(dir, "rewa.http.json");
  writeFileSync(config, JSON.stringify({
    schema: "rewa.http/1",
    source: { run: ["node", "server.mjs"], env: { PORT: "{port}" } },
    candidate: { run: [python, "port.py"], env: { PORT: "{port}", BUG: bug } },
    fresh: ["data"],
    requests: "requests.jsonl",
    ...more,
  }));
  return config;
}
