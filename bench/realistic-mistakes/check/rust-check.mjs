// Calls every Rust port of the set and its original on my inputs. Independent of REWA.
import { readdirSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { inputs } from "./inputs.mjs";
import { answers } from "./original.mjs";
const here = fileURLToPath(new URL(".", import.meta.url));
const ids = readdirSync(here + "../ports/rust");
const calls = {
  "ts-initials": "json!({\"ok\": m::initials(s(&a[0]))})",
  "ts-order": "{ let lines: Vec<m::OrderLine> = list(&a[0]).iter().map(|l| m::OrderLine { price: n(&l[\"price\"]), quantity: n(&l[\"quantity\"]), discount: l.get(\"discount\").map(n) }).collect(); json!({\"ok\": m::order_total(&lines, a.get(1).map(n))}) }",
  "ts-months": "res(m::add_months(s(&a[0]), n(&a[1])))",
  "ts-sales": "{ let sales: Vec<m::Sale> = list(&a[0]).iter().map(|l| m::Sale { product: s(&l[\"product\"]).to_string(), amount: n(&l[\"amount\"]) }).collect(); json!({\"ok\": m::sales_by_product(&sales).iter().map(|r| json!({\"product\": r.product, \"count\": r.count, \"total\": r.total})).collect::<Vec<_>>()}) }",
  "js-slug": "{ let o = a.get(1).map(|o| m::SlugOptions { separator: o.get(\"separator\").map(|v| s(v).to_string()), max_length: o.get(\"maxLength\").map(n) }); json!({\"ok\": m::slugify(s(&a[0]), o.as_ref())}) }",
  "js-duration": "res(m::parse_duration(s(&a[0])))",
  "js-patch": "{ let p = &a[0]; let q = &a[1]; let r = m::apply_patch(&m::Profile { name: s(&p[\"name\"]).to_string(), email: p[\"email\"].as_str().map(str::to_string), age: p[\"age\"].as_f64() }, &m::Patch { name: q.get(\"name\").map(|v| s(v).to_string()), email: q.get(\"email\").map(|v| v.as_str().map(str::to_string)), age: q.get(\"age\").map(Value::as_f64) }); json!({\"ok\": {\"name\": r.name, \"email\": r.email, \"age\": r.age}}) }",
  "js-csv": "{ let rows: Vec<HashMap<String, Option<String>>> = list(&a[0]).iter().map(|r| r.as_object().unwrap().iter().map(|(k, v)| (k.clone(), v.as_str().map(str::to_string))).collect()).collect(); let columns: Vec<String> = list(&a[1]).iter().map(|c| s(c).to_string()).collect(); json!({\"ok\": m::to_csv(&rows, &columns)}) }",
  "py-wrap": "res(m::wrap_text(s(&a[0]), a.get(1).and_then(Value::as_i64)))",
  "py-split": "res(m::split_bill(a[0].as_i64().unwrap(), a[1].as_i64().unwrap()))",
  "py-week": "res(m::iso_week(s(&a[0])))",
  "py-top": "{ let orders: Vec<m::Order> = list(&a[0]).iter().map(|o| m::Order { customer: s(&o[\"customer\"]).to_string(), amount: o[\"amount\"].as_i64().unwrap() }).collect(); json!({\"ok\": m::top_customers(&orders, a.get(1).and_then(Value::as_i64))}) }",
};
const arms = [];
let mods = "";
for (const id of ids) for (const file of readdirSync(here + "../ports/rust/" + id)) {
  const variant = file.slice(0, -3), mod = `${id}__${variant}`.replaceAll("-", "_");
  mods += `#[allow(dead_code)]\n#[path = "../../../ports/rust/${id}/${file}"]\nmod ${mod};\n`;
  arms.push(`"${id} ${variant}" => { use ${mod} as m; ${calls[id]} }`);
}
writeFileSync(here + "rust/src/main.rs", `use serde_json::{Value, json};
use std::collections::HashMap;
${mods}
fn s(v: &Value) -> &str { v.as_str().unwrap() }
fn n(v: &Value) -> f64 { v.as_f64().unwrap() }
fn list(v: &Value) -> &Vec<Value> { v.as_array().unwrap() }
fn res<T: Into<Value>>(r: Result<T, (&'static str, String)>) -> Value { match r { Ok(v) => json!({"ok": v.into()}), Err((class, text)) => json!({"err": [class, text]}) } }
#[allow(unused)]
fn call(name: &str, a: &[Value]) -> Value { let _ = HashMap::<String, String>::new(); match name { ${arms.join("\n")} _ => panic!("no port") } }
fn main() {
    std::panic::set_hook(Box::new(|_| {}));
    let all: Value = serde_json::from_reader(std::io::stdin()).unwrap();
    for item in list(&all) {
        let name = s(&item["port"]).to_string(); let args = list(&item["args"]).clone();
        let out = std::panic::catch_unwind(|| call(&name, &args)).unwrap_or_else(|_| json!({"err": ["panic", ""]}));
        println!("{out}");
    }
}
`);
const work = [], expected = {};
for (const id of ids) {
  expected[id] = await answers(id);
  for (const file of readdirSync(here + "../ports/rust/" + id)) inputs[id].forEach((args, i) => work.push({ id, variant: file.slice(0, -3), i, port: `${id} ${file.slice(0, -3)}`, args }));
}
const run = spawnSync("cargo", ["run", "--quiet", "--manifest-path", here + "rust/Cargo.toml"], { input: JSON.stringify(work), encoding: "utf8", maxBuffer: 1e9 });
if (run.status !== 0) { console.error(run.stderr.slice(0, 6000)); process.exit(1); }
const lines = run.stdout.trim().split(/\r?\n/).map(line => JSON.parse(line));
const canon = v => JSON.stringify(v, (k, x) => x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort()) : Object.is(x, -0) ? 0 : x);
const result = {};
work.forEach((w, at) => {
  const want = expected[w.id][w.i], got = lines[at];
  const entry = (result[w.id] ??= {})[w.variant] ??= { inputs: 0, differ: [] };
  entry.inputs++;
  if (canon(want) !== canon(got)) entry.differ.push({ args: w.args, original: want, port: got });
});
writeFileSync(here + "rust-check.json", JSON.stringify(result, null, 1));
for (const [id, variants] of Object.entries(result)) for (const [variant, r] of Object.entries(variants)) {
  const good = variant === "right" ? r.differ.length === 0 : r.differ.length > 0;
  const first = r.differ[0];
  console.log(`${good ? "ok " : "BAD"} ${id} ${variant}: ${r.differ.length} of ${r.inputs} differ` + (first ? `   ${JSON.stringify(first.args)} original ${JSON.stringify(first.original)} port ${JSON.stringify(first.port)}` : ""));
}
