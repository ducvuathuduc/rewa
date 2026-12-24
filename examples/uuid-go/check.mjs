// Run against a trusted, pinned source checkout and a separately authored Go module.
// The observer is outside the candidate, so it exercises the exported package API.
import { spawnSync, execFileSync } from "node:child_process";
import {
  writeFileSync,
  readFileSync,
  copyFileSync,
  mkdtempSync,
  lstatSync, mkdirSync, readdirSync,
} from "node:fs";
import {createHash} from "node:crypto";
import ts from "typescript";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
if (!process.argv[2])
  throw Error("Pass the trusted uuid checkout containing go-port/");
const root = resolve(process.argv[2]);
const dir = mkdtempSync(join(tmpdir(), "rewa-uuid-"));
console.log("Evidence", dir);
const here = fileURLToPath(new URL(".", import.meta.url));
const git = (...args) =>
  execFileSync("git", ["-C", root, ...args], { encoding: "utf8" }).trim();
assert.equal(
  git("rev-parse", "HEAD"),
  "4337511b5539394296d45d1ce3e07daa51ce968a",
);
assert.equal(
  git("status", "--porcelain", "--", "src", "package.json", "tsconfig.json"),
  "",
  "Source checkout changed",
);
const out = join(dir, "source");
const hashes = JSON.parse(readFileSync(join(here, "source.json"), "utf8"));
// Only run the pinned inputs. Do not install dependencies in the source tree.
const tests = [];
for (const [name, hash] of Object.entries(hashes)) {
  const input = readFileSync(join(root, name), "utf8").replaceAll("\r\n", "\n");
  assert.equal(createHash("sha256").update(input).digest("hex"), hash, "Changed source: " + name);
  if (!name.startsWith("src/") || !name.endsWith(".ts")) continue;
  const file = join(out, name.slice(4, -3) + ".js");
  mkdirSync(dirname(file), {recursive:true});
  writeFileSync(file, ts.transpileModule(input, {
    fileName:name,compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}
  }).outputText);
  // Match the upstream "node --test dist-node/test/*.js" command, including
  // its test_constants module which Node reports as a file-level test.
  if (name.startsWith("src/test/")) tests.push(file);
}
writeFileSync(join(out, "package.json"), '{"type":"module"}');
function run(label, command, args, cwd) {
  const result = spawnSync(command, args, {cwd, encoding:"utf8", windowsHide:true, timeout:120000, maxBuffer:8*1024*1024});
  const text = (result.stdout ?? "") + (result.stderr ?? "");
  writeFileSync(join(dir,label+".log"), text);
  if (result.status !== 0) throw Error(label+" failed: "+(result.error?.message ?? text.slice(0,3500)));
  return text;
}
const baseline = run("node-tests",process.execPath,["--test","--test-reporter=tap",...tests],dir);
assert.ok(/^# pass 84\s*$/m.test(baseline),baseline.slice(-460));
console.log("Source tests: 84 passed");
const source = await import(pathToFileURL(join(out, "index.js")).href);
const { TESTS } = await import(
  pathToFileURL(join(out, "test/test_constants.js")).href
);
const port = join(dir, "candidate");
function snapshot(from, to) {
  assert.ok(lstatSync(from).isDirectory(),"Expected a real Go module directory");
  mkdirSync(to);
  for(const entry of readdirSync(from,{withFileTypes:true})){
    const src=join(from,entry.name), dest=join(to,entry.name);
    if(entry.isSymbolicLink()) throw Error("Linked candidate files are unsupported");
    if(entry.isDirectory()) snapshot(src,dest);
    else if(entry.isFile() && (entry.name.endsWith(".go") || entry.name==="go.mod")){
      assert.equal(lstatSync(src).nlink,1,"Hard-linked candidate files are unsupported");
      copyFileSync(src,dest);
    }
  }
}
snapshot(join(root,"go-port"),port);
for (const f of ["consumer.go", "consumer_test.go"])
  copyFileSync(join(here, f), join(dir, f));
const modulePath = /^module\s+([\w./-]+)\s*$/m.exec(
  readFileSync(join(port, "go.mod"), "utf8"),
)?.[1];
assert.equal(
  modulePath,
  "github.com/uuidjs/uuid/go-port",
  "Unexpected candidate module. Adapt the external consumer for other Go APIs.",
);
writeFileSync(
  join(dir, "go.mod"),
  [
    "module example.org/uuid-observer",
    "go 1.23",
    "require " + modulePath + " v0.0.0",
    "replace " +
      modulePath +
      " => " +
      JSON.stringify(port.replaceAll("\\", "/")),
    "",
  ].join("\n"),
);
process.env.GOWORK = "off";
process.env.GOPROXY = "off";
process.env.GOTOOLCHAIN = "local";
process.env.GOENV = "off";
process.env.CGO_ENABLED = "0";
process.env.GOFLAGS = "-mod=readonly";
const binary = join(dir, process.platform === "win32" ? "uuid.exe" : "uuid");
const go = process.env.GO_BIN || "go";
const inputs = [],
  expected = [],
  actual = [];
function add(api, args, fn) {
  const id = String(inputs.length);
  inputs.push({ api, id, args });
  let value;
  try {
    value = fn();
    if (value instanceof Uint8Array) value = Array.from(value);
  } catch (e) {
    value = { error: e.message };
  }
  expected.push({ api, id, value });
}
for (const api of ["NIL", "MAX"]) add(api, [], () => source[api]);
for (const s of [
  ...new Set([
    ...TESTS.map((t) => t.value).filter((s) => typeof s === "string"),
    "a",
    "🐲",
    "A2B3C4D5-AABB-4222-A0CC-1234567890DD",
    "123e4567-e89b-42d3-a456-426614174000\n",
  ]),
]) {
  for (const api of ["parse", "validate", "version"])
    add(api, [s], () => source[api](s));
  if (source.validate(s)) {
    const b = Array.from(source.parse(s));
    for (const off of [0, 2]) {
      const input = [...new Array(off).fill(66), ...b, 77];
      add("stringify", [input, off], () =>
        source.stringify(new Uint8Array(input), off),
      );
    }
  }
}
for (const api of ["v3", "v5"])
  for (const name of ["abc", "𐐷 Sài Gòn", "", "café", "a\0b", "e\u0301"]) {
    for (const ns of [
      source[api].URL,
      source[api].DNS,
      "123e4567-e89b-42d3-a456-426614174000",
    ])
      add(api, [name, ns], () => source[api](name, ns));
  }
for (let i = 0; i < 40; i++) {
  const random = Array.from(
    { length: 16 },
    (_, j) => (i * 37 + j * 11 + 217) % 256,
  );
  const msecs = [0, 1321645585614, 1727628384660, 4102444800000][i % 4];
  const nsecs = [0, 4383, 4384, 9999][Math.floor(i / 4) % 4];
  const seq = [0, 1, 2147483647, 4294967295][Math.floor(i / 4) % 4];
  const o = { msecs, nsecs, seq, clockseq: (i * 391) % 16384, random };
  for (const api of ["v1", "v4", "v6", "v7"])
    add(api, [o], () => source[api]({ ...o, random: new Uint8Array(random) }));
  const v1 = source.v1({ ...o, random: new Uint8Array(random) });
  const v6 = source.v6({ ...o, random: new Uint8Array(random) });
  add("v1ToV6", [v1], () => source.v1ToV6(v1));
  add("v6ToV1", [v6], () => source.v6ToV1(v6));
}
for (const api of ["v1", "v6"])
  for (const variant of [0, 64, 128, 192, 255]) {
    const random = Array.from({ length: 16 }, (_, i) =>
      i === 8 ? variant : i * 11,
    );
    const options = { msecs: 1321645585614, nsecs: 4384, random };
    add(api, [options], () =>
      source[api]({ ...options, random: new Uint8Array(random) }),
    );
  }
for (const api of ["v1", "v4", "v6", "v7"]) {
  const o = { random: [0, 1, 2] };
  add(api, [o], () => source[api]({ random: new Uint8Array(o.random) }));
}
for (const api of ["v3", "v5"])
  add(api, ["name", "bad"], () => source[api]("name", "bad"));
for (const api of ["v1ToV6", "v6ToV1"])
  add(api, ["bad"], () => source[api]("bad"));
for (const [a, off] of [
  [[], 0],
  [Array(16).fill(0), 1],
  [Array(16).fill(0), -1],
  [Array(16).fill(42), 0],
]) {
  add("stringify", [a, off], () => source.stringify(new Uint8Array(a), off));
}
writeFileSync(join(dir, "inputs.json"), JSON.stringify(inputs));
function cli(program, args, v) {
  const r = spawnSync(program, args, {
    cwd: dir,
    encoding: "utf8",
    timeout: 5000,
    windowsHide: true,
  });
  if (r.error || r.signal) throw r.error || Error(r.signal);
  let out = r.stdout.replaceAll("\r\n", "\n");
  if (
    v &&
    source.validate(out.trim()) &&
    source.version(out.trim()) === v &&
    out === out.trim() + "\n"
  )
    out = "<uuid v" + v + ">";
  // JS assertion stack paths and Go runtime diagnostics differ. Check the message category.
  const err = r.stderr
    ? r.stderr.match(
        /(v[35] (?:name|namespace) not specified|Invalid UUID)/,
      )?.[0] || r.stderr.slice(0, 160)
    : "";
  return { exit: r.status, out, err };
}
const cmds = [
  [],
  ["--help"],
  ["bad"],
  ["v1"],
  ["v4"],
  ["v6"],
  ["v7"],
  ["v4", "--help"],
  ["v3"],
  ["v5", "abc"],
  ["v5", "abc", "bad"],
];
for (const api of ["v3", "v5"])
  for (const ns of ["URL", "DNS", source.NIL])
    cmds.push([api, "Sài Gòn 🔬", ns]);
const cliInputs = cmds.map((args, i) => ({
  api: "cli:uuid",
  id: "cli-" + i,
  args,
  v:
    args.length === 0
      ? 4
      : /^v[1467]$/.test(args[0]) && !args.includes("--help")
        ? Number(args[0][1])
        : 0,
}));
for (const { api, id, args, v } of cliInputs)
  expected.push({
    api,
    id,
    value: cli(process.execPath, [join(out, "uuid-bin.js"), ...args], v),
  });
const save = (name, list) =>
  writeFileSync(
    join(dir, name + ".jsonl"),
    list.map((x) => JSON.stringify(x)).join("\n") + "\n",
  );
save("source", expected);
console.log(
  "Reference",
  expected.length,
  "observations",
  new Set(expected.map((r) => r.api)).size,
  "public entries",
);
if (process.argv.includes("--reference")) process.exit(0);
const native = run("go-tests",go,["test","-count=1","-json","./..."],port);
const events = native.trim().split(/\r?\n/).map(line => JSON.parse(line));
const passed=events.filter(e=>e.Action==="pass" && e.Test);
assert.ok(passed.length>0,"Add native Go tests to go-port/");
assert.ok(!events.some(e=>e.Action==="skip" && e.Test),"Skipped Go test");
console.log("Native Go tests and subtests passed:",passed.length);
run("go-vet",go,["vet","./..."],port);
console.log("Go vet passed");
execFileSync(go, ["build", "-o", binary, "./cmd/uuid"], {
  cwd: port,
  stdio: "inherit",
});
for (const { api, id, args, v } of cliInputs)
  actual.push({ api, id, value: cli(binary, args, v) });
const raw = execFileSync(go, ["run", "."], {
  cwd: dir,
  input: JSON.stringify(inputs),
  encoding: "utf8",
  maxBuffer: 10000000,
});
actual.push(...JSON.parse(raw));
save("target", actual);
const diffs = expected.filter(
  (row) =>
    !isDeepStrictEqual(
      row,
      actual.find((r) => r.api === row.api && r.id === row.id),
    ),
);
console.log(
  "Differences",
  diffs.length,
  JSON.stringify(
    diffs.slice(0, 4).map((r) => [r, actual.find((a) => a.id === r.id)]),
  ),
);
const result = spawnSync(
  process.execPath,
  [
    join(here, "../../dist/rewa-cli.js"),
    "repo",
    "--repo",
    root,
    "--expected",
    join(dir, "source.jsonl"),
    "--actual",
    join(dir, "target.jsonl"),
  ],
  { encoding: "utf8" },
);
console.log(result.stdout.slice(0, 700), result.stderr);
writeFileSync(join(dir, "comparison.json"), result.stdout);
const consumer = spawnSync(go, ["test", "-v", "-count=1", "./..."], {
  cwd: dir,
  encoding: "utf8",
  timeout: 120000,
});
writeFileSync(
  join(dir, "consumer.log"),
  (consumer.stdout ?? "") + (consumer.stderr ?? ""),
);
console.log(consumer.stdout, consumer.stderr);
process.exitCode =
  result.status === 0 && !diffs.length && consumer.status === 0 ? 0 : 1;
