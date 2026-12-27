// Calls every Go port of the set and its original on my inputs. Independent of REWA.
import { cpSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { inputs } from "./inputs.mjs";
import { answers } from "./original.mjs";
const here = fileURLToPath(new URL(".", import.meta.url));
const ids = readdirSync(here + "../ports/go");
const types = { "ts-order": ["OrderTotal", "[]%s.OrderLine", "*float64"], "ts-sales": ["SalesByProduct", "[]%s.Sale"], "js-duration": ["ParseDuration", "string"], "js-patch": ["ApplyPatch", "%s.Profile", "%s.Patch"], "py-wrap": ["WrapText", "string", "*int64"], "py-split": ["SplitBill", "int64", "int64"] };
const fails = new Set(["js-duration", "py-wrap", "py-split"]);
rmSync(here + "go", { recursive: true, force: true });
const imports = [], arms = [];
for (const id of ids) for (const file of readdirSync(here + "../ports/go/" + id)) {
  const pkg = `${id}_${file.slice(0, -3)}`.replaceAll("-", "_");
  mkdirSync(`${here}go/${pkg}`, { recursive: true }); cpSync(`${here}../ports/go/${id}/${file}`, `${here}go/${pkg}/port.go`);
  imports.push(`${pkg} "check/${pkg}"`);
  const [name, ...params] = types[id];
  const read = params.map((t, i) => `var a${i} ${t.replace("%s", pkg)}; if len(args) > ${i} { must(json.Unmarshal(args[${i}], &a${i})) }`).join("; ");
  const call = `${pkg}.${name}(${params.map((_, i) => "a" + i).join(", ")})`;
  arms.push(`case "${id} ${file.slice(0, -3)}": ${read}; ${fails.has(id) ? `r, err := ${call}; if err != nil { return map[string]any{"err": []string{strings.TrimPrefix(fmt.Sprintf("%T", err), "ported."), err.Error()}} }; return map[string]any{"ok": r}` : `return map[string]any{"ok": ${call}}`}`);
}
writeFileSync(here + "go/go.mod", "module check\n\ngo 1.25\n");
writeFileSync(here + "go/main.go", `package main
import ("bufio"; "encoding/json"; "fmt"; "os"; "strings"
${imports.join("\n")}
)
func must(err error) { if err != nil { panic(err) } }
func call(name string, args []json.RawMessage) (out map[string]any) {
	defer func() { if r := recover(); r != nil { out = map[string]any{"err": []string{"panic", ""}} } }()
	switch name { ${arms.join("\n")} }
	panic("no port")
}
func main() {
	var all []struct { Port string; Args []json.RawMessage }
	must(json.NewDecoder(os.Stdin).Decode(&all))
	w := bufio.NewWriter(os.Stdout); defer w.Flush()
	for _, item := range all { b, err := json.Marshal(call(item.Port, item.Args)); must(err); fmt.Fprintln(w, string(b)) }
}
`);
const work = [], expected = {};
for (const id of ids) { expected[id] = await answers(id); for (const file of readdirSync(here + "../ports/go/" + id)) inputs[id].forEach((args, i) => { for (let n = 0; n < (file.startsWith("map-order") ? 8 : 1); n++) work.push({ id, variant: file.slice(0, -3), i, port: `${id} ${file.slice(0, -3)}`, args }); }); }
const run = spawnSync("go", ["run", "."], { cwd: here + "go", input: JSON.stringify(work), encoding: "utf8", maxBuffer: 1e9, env: { ...process.env, CGO_ENABLED: "0" } });
if (run.status !== 0) { console.error(run.stderr.slice(0, 5000)); process.exit(1); }
const lines = run.stdout.trim().split(/\r?\n/).map(line => JSON.parse(line));
const canon = v => JSON.stringify(v, (k, x) => x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort()) : x);
const result = {};
work.forEach((w, at) => { const want = expected[w.id][w.i], got = lines[at], e = (result[w.id] ??= {})[w.variant] ??= { inputs: 0, differ: [] }; e.inputs++; if (canon(want) !== canon(got)) e.differ.push({ args: w.args, original: want, port: got }); });
writeFileSync(here + "go-check.json", JSON.stringify(result, null, 1));
for (const [id, variants] of Object.entries(result)) for (const [variant, r] of Object.entries(variants)) { const good = variant === "right" ? !r.differ.length : r.differ.length > 0, f = r.differ[0]; console.log(`${good ? "ok " : "BAD"} ${id} ${variant}: ${r.differ.length} of ${r.inputs} differ` + (f ? `   ${JSON.stringify(f.args)} original ${JSON.stringify(f.original)} port ${JSON.stringify(f.port)}` : "")); }
