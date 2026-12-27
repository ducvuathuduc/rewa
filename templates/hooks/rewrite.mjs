// What the {{product}} hooks know about an open rewrite: the files the rewrite commands of {{product}}
// keeps in .rewa/rewrite/. They only read, and answer nothing when there is none.
import { closeSync, fstatSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";

/** What the client sends, with the folder of the session. */
export async function payload() {
  let raw = "";
  for await (const chunk of process.stdin) raw += chunk;
  let data = {};
  try {
    data = JSON.parse(raw) ?? {};
  } catch {
    // no payload: use the working directory
  }
  return { raw, data, cwd: typeof data.cwd === "string" && isAbsolute(data.cwd) ? data.cwd : process.cwd() };
}

/** The last bytes of a transcript. A long session has a very large one. */
export function tail(path, bytes = 4_000_000) {
  if (typeof path !== "string" || path === "") return "";
  let file;
  try {
    file = openSync(path, "r");
    const size = fstatSync(file).size;
    const buffer = Buffer.alloc(Math.min(size, bytes));
    readSync(file, buffer, 0, buffer.length, size - buffer.length);
    return buffer.toString("utf8");
  } catch {
    return "";
  } finally {
    if (file !== undefined) closeSync(file);
  }
}

const time = (path) => statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? 0;

/** The rewrite of the nearest folder at or above `cwd`, or undefined. */
export function openRewrite(cwd) {
  for (let root = cwd; ; root = dirname(root)) {
    const folder = join(root, ".rewa", "rewrite");
    if (time(join(folder, "plan.json")) > 0) {
      try {
        const plan = JSON.parse(readFileSync(join(folder, "plan.json"), "utf8"));
        const state = JSON.parse(readFileSync(join(folder, "state.json"), "utf8"));
        const count = (...is) => plan.packages.filter((p) => is.includes(state[p.id]?.status)).length;
        const report = time(join(folder, "report.json")) >= time(join(folder, "state.json")) ? JSON.parse(readFileSync(join(folder, "report.json"), "utf8")).decision : "";
        return { root, plan, state, total: plan.packages.length, done: count("passed", "built"), blocked: count("blocked"), report: String(report) };
      } catch {
        return undefined;
      }
    }
    if (dirname(root) === root) return undefined;
  }
}

/** True when the whole program passed its last check and no part was changed after it. */
export const finished = (r) => /^passed$/i.test(r.report);

export function answer(output) {
  process.stdout.write(`${JSON.stringify(output)}\n`);
}
