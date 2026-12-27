// Calls one original on the inputs: node original.mjs ts-order  ->  one JSON line per input.
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";
import { inputs } from "./inputs.mjs";
const units = {
  "ts-initials": ["src/avatar.ts", "initials"], "ts-order": ["src/order.ts", "orderTotal"], "ts-months": ["src/dates.ts", "addMonths"], "ts-sales": ["src/sales.ts", "salesByProduct"],
  "js-slug": ["src/slug.js", "slugify"], "js-duration": ["src/duration.js", "parseDuration"], "js-patch": ["src/profile.js", "applyPatch"], "js-csv": ["src/csv.js", "toCsv"],
  "py-wrap": ["wrap", "wrap_text"], "py-split": ["bill", "split_bill"], "py-week": ["week", "iso_week"], "py-top": ["customers", "top_customers"],
};
export async function answers(id) {
  const [file, name] = units[id];
  if (id.startsWith("py-")) {
    const code = `import json,sys\nsys.path.insert(0, sys.argv[1])\nf=getattr(__import__(sys.argv[2]), sys.argv[3])\nsys.stdin.reconfigure(encoding="utf-8")\nsys.stdout.reconfigure(encoding="utf-8")\nfor a in json.load(sys.stdin):\n    try: r={"ok": f(*a)}\n    except Exception as e: r={"err": [type(e).__name__, str(e)]}\n    print(json.dumps(r, ensure_ascii=False))`;
    const run = spawnSync("python", ["-I", "-c", code, fileURLToPath(new URL(`../originals/${id}/src`, import.meta.url)), file, name], { input: JSON.stringify(inputs[id]), encoding: "utf8" });
    if (run.status !== 0) throw new Error(run.stderr);
    return run.stdout.trim().split(/\r?\n/).map(line => JSON.parse(line));
  }
  const module = await import(new URL(`../originals/${id}/${file}`, import.meta.url));
  return inputs[id].map(args => {
    try { return JSON.parse(JSON.stringify({ ok: module[name](...structuredClone(args)) })); } catch (e) { return { err: [e.name, e.message] }; }
  });
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) for (const id of process.argv[2] ? [process.argv[2]] : Object.keys(units)) {
  const out = await answers(id);
  console.log("== " + id); out.forEach((o, i) => console.log(JSON.stringify(inputs[id][i]), "=>", JSON.stringify(o)));
}
