import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  lstatSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import { homedir, tmpdir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import { isDeepStrictEqual } from "node:util";
import { snapshot, analyze } from "./analyze.js";
import { authoredMessages } from "../adapters/authored.js";
import { sameName, scanGoPort } from "../adapters/lang/go.js";
import { sameKind } from "../engine/differ.js";
import { LAST_DIGITS, floatsEqual } from "../engine/numeric-policy.js";
import { httpPlan } from "./http-plan.js";
import { packageTypes } from "./types.js";
import { UNTYPED } from "./cases.js";
import { withLocalPaths } from "../setup/launch.js";
import { parseExact, sameExact } from "../rewa/exact-json.js";
import type { Case, Extra } from "./oracle.js";
import type { ToolOutcome } from "../mcp/tools.js";

export const projectTools = ["generate_go_tests", "verify_go_port"] as const;

/**
 * argv of a port-project worker next to this module: the built .js file, or
 * the .ts source under tsx when REWA runs from source (tests), so a run never
 * depends on a stale dist build.
 */
function worker(name: "oracle" | "http-worker"): string[] {
  const fromSource = import.meta.url.endsWith(".ts");
  const file = fileURLToPath(new URL("./" + name + (fromSource ? ".ts" : ".js"), import.meta.url));
  // Workers run in a temporary directory, so tsx is resolved from this package.
  return fromSource ? ["--import", pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href, file] : [file];
}
/** Text of the port's Go files, for a seed; `copyGo` checks the folder itself. */
function goFiles(port: string): string[] {
  try {
    return readdirSync(port, { recursive: true, encoding: "utf8" })
      .filter((f) => f.endsWith(".go"))
      .sort()
      .map((f) => f.replace(/\\/g, "/") + "\n" + readFileSync(join(port, f), "utf8"));
  } catch {
    return [];
  }
}
const hash = (s: string) => createHash("sha256").update(s).digest("hex");

function environment() {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (
      /^(PATH|PATHEXT|SYSTEMROOT|SYSTEMDRIVE|WINDIR|COMSPEC|TEMP|TMP|TMPDIR|HOME|USERPROFILE|APPDATA|LOCALAPPDATA|PROGRAMFILES|GOCACHE|GO_BIN|LANG|LC_ALL)$/i.test(
        key,
      )
    )
      env[key] = value;
  }
  return {
    ...withLocalPaths({ home: homedir(), env }),
    GOWORK: "off",
    GOTOOLCHAIN: "local",
    GOPROXY: "off",
    GOENV: "off",
    CGO_ENABLED: "0",
    TZ: "UTC",
  };
}

function call(
  command: string,
  args: string[],
  cwd: string,
  log: string,
  timeout = 300000,
) {
  const r = spawnSync(command, args, {
    cwd,
    env: environment(),
    encoding: "utf8",
    timeout,
    windowsHide: true,
    maxBuffer: 8 * 1024 * 1024,
  });
  const output = (r.stdout ?? "") + (r.stderr ?? "");
  writeFileSync(log, output);
  if (r.status !== 0) {
    const useful = output
      .split(/\r?\n/)
      .map((line) => {
        if (!args.includes("-json")) return line;
        try {
          const event = JSON.parse(line);
          return String(event.Output ?? "").trim();
        } catch {
          return line;
        }
      })
      .filter((s) =>
        /FAIL|Error|panic|\.go:\d+|\.js:\d+|mismatch|undefined|cannot find/i.test(
          s,
        ),
      );
    throw Error(
      (r.error?.message ?? "") +
        ((useful.length ? useful.join("\n") : output).slice(0, 5800) ||
          "No process result"),
    );
  }
  return output;
}

function copyGo(root: string, out: string) {
  const hashes: Record<string, string> = {};
  let total = 0;
  function visit(rel: string) {
    const dir = join(root, rel);
    if (!lstatSync(dir).isDirectory())
      throw Error("Expected the port to be a real directory");
    mkdirSync(join(out, rel), { recursive: true });
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isSymbolicLink())
        throw Error("Linked Go file or directory refused");
      if (entry.name.startsWith(".") || entry.name === "vendor") continue;
      const file = join(rel, entry.name);
      if (entry.isDirectory()) {
        visit(file);
        continue;
      }
      if (!(
        /\.(?:go|html|tmpl|css|txt|json)$/.test(entry.name) || file === "go.mod"
      ))
        continue;
      const path = join(root, file);
      const info = lstatSync(path);
      if (
        !info.isFile() ||
        info.nlink !== 1 ||
        (total += info.size) > 16 * 2 ** 20
      )
        throw Error("Invalid or excessive Go input");
      const data = readFileSync(path, "utf8");
      hashes[file] = hash(data);
      writeFileSync(join(out, file), data);
    }
  }
  visit("");
  if (!hashes["go.mod"]) throw Error("Create go.mod in the port directory first");
  return hashes;
}

/** What a Go string holds in place of half a surrogate pair. */
const utf8 = (v: unknown): unknown =>
  typeof v === "string"
    ? v.replace(/\p{Cs}/gu, "\ufffd")
    : Array.isArray(v)
      ? v.map(utf8)
      : v !== null && typeof v === "object" && Object.getPrototypeOf(v) === Object.prototype
        ? Object.fromEntries(Object.entries(v).map(([k, x]) => [utf8(k), utf8(x)]))
        : v;

/** Up to five places of the port, `file.go:from-to`, that ran in no call. */
function neverRan(profile: string, module: string): string[] {
  const ran = new Map<string, boolean>();
  for (const line of profile.split(/\r?\n/)) {
    const m = /^(.+\.go):(\d+)\.\d+,(\d+)\.\d+ (\d+) (\d+)$/.exec(line);
    if (!m || m[4] === "0" || !m[1].startsWith(module + "/")) continue;
    const at = `${m[1].slice(module.length + 1)}:${m[2]}${m[2] === m[3] ? "" : "-" + m[3]}`;
    ran.set(at, ran.get(at) === true || m[5] !== "0");
  }
  return [...ran].filter(([at, yes]) => !yes && !at.startsWith("cmd/")).map(([at]) => at).slice(0, 5);
}

const isUndefined = (v: unknown): boolean => v !== null && typeof v === "object" && (v as { $undefined?: unknown }).$undefined === true;

/** A value of the port as the original would write it: no property that holds undefined, and undefined for nil where null cannot be meant. */
function asOriginal(want: unknown, got: unknown, undefinedOnly: boolean): unknown {
  if (got === null) return undefinedOnly && isUndefined(want) ? want : got;
  if (Array.isArray(got)) return got.map((x, i) => asOriginal(Array.isArray(want) ? want[i] : undefined, x, undefinedOnly));
  if (typeof got !== "object" || Object.getPrototypeOf(got) !== Object.prototype || isUndefined(got)) return got;
  const known = (want ?? {}) as Record<string, unknown>;
  return Object.fromEntries(Object.entries(got).filter(([, v]) => !isUndefined(v)).map(([k, v]) => [k, asOriginal(known[k], v, undefinedOnly)]));
}

/** What one call did (oracle.ts, compare_test.go.tmpl). */
type Answer = { result?: unknown; error?: unknown; kind?: string; [more: string]: unknown };

const lastDigits = (a: number, b: number): boolean => floatsEqual(a, b, LAST_DIGITS);

/** What is known of one function when its answers are compared. */
interface Known {
  /** Its result can be undefined and never null. */
  undefinedOnly: boolean;
  /** It uses powers or functions such as sin. */
  approximate: boolean;
}

/**
 * Two answers to one call are the same. The words and the kind of an error
 * count when the program made it; one of the JavaScript runtime, `Unexpected
 * token`, only has to be an error.
 */
function sameAnswer(want: Answer, got: Answer | undefined, authored: (message: string) => boolean, own: boolean | undefined, { undefinedOnly, approximate }: Known): boolean {
  if (got === null || typeof got !== "object") return false;
  const close = approximate ? lastDigits : undefined;
  if (typeof want.error !== "string" || typeof got.error !== "string") return sameExact(want, { ...got, ...("result" in got ? { result: asOriginal(want.result, got.result, undefinedOnly) } : {}) }, close);
  const { error, kind = "Error", ...rest } = want;
  const { error: text, kind: name = "error", ...others } = got;
  if (!sameExact(rest, others, close)) return false;
  return !(own ?? authored(error as string)) || (error === text && (kind === "Error" || kind === "NonError" || sameKind(kind, name)));
}

/** Names of the port for the names of the original, and its error variables: MAX_USERS can be MaxUsers or MAX_USERS in Go. */
function goNames(port: string, bindings: readonly { api: string; symbol: string; target: string }[]): { targets: Map<string, string>; errors: string[] } {
  const own: string[] = [];
  let errors: string[] = [];
  try {
    const root = scanGoPort(port).packages.find((p) => p.dir === "");
    own.push(...(root === undefined ? [] : [...root.functions.keys(), ...root.vars, ...root.consts].filter((n) => /^\p{Lu}/u.test(n))));
    errors = [...(root?.vars ?? [])].filter((n) => /^Err\p{Lu}/u.test(n));
  } catch {
    // A port without a function: its build says what is missing.
  }
  const targets = bindings.map((b): [string, string] => {
    const near = own.includes(b.target) ? [b.target] : own.filter((n) => sameName(n, b.target));
    return [b.api, near.length === 1 ? near[0]! : b.target];
  });
  return { targets: new Map(targets), errors };
}

const lines = (rows: unknown[]) =>
  rows.map((v) => JSON.stringify(v)).join("\n") + "\n";

/** Language version for the generated tests: the port's own, because a module cannot require one that needs a newer Go. */
function goLine(manifest: string): string {
  const own = existsSync(manifest) ? /^go[ \t]+(1\.(\d+)\S*)/m.exec(readFileSync(manifest, "utf8")) : null;
  return own !== null && Number(own[2]) > 23 ? own[1]! : "1.23";
}

function buildCandidate(
  port: string,
  dir: string,
  target: string,
  step: (at: string) => void,
) {
  step("candidate");
  const go = process.env.GO_BIN || "go";
  const hashes = copyGo(port, target);
  const mod = readFileSync(join(target, "go.mod"), "utf8");
  const module = /^module\s+([A-Za-z0-9._/-]+)\s*$/m.exec(mod)?.[1];
  if (!module || /^\s*(replace|toolchain|require|tool)\b/m.test(mod))
    throw Error(
      "Use a local standard-library Go module without external directives",
    );

  writeFileSync(join(dir, "candidate.json"), JSON.stringify(hashes, null, 2));
  step("native tests");
  const testlog = call(
    go,
    ["test", "-json", "-count=1", "./..."],
    target,
    join(dir, "native.log"),
  );
  const events = testlog
    .trim()
    .split(/\r?\n/)
    .flatMap((line) => {
      try {
        return [JSON.parse(line)];
      } catch {
        return [];
      }
    });
  const nativePassed = events.filter(
    (e) => e.Action === "pass" && e.Test,
  ).length;
  const nativeSkipped = events.filter(
    (e) => e.Action === "skip" && e.Test,
  ).length;
  step("go vet");
  call(go, ["vet", "./..."], target, join(dir, "vet.log"));
  return { go, hashes, module, nativePassed, nativeSkipped };
}

export function runPort(
  root: string,
  verify: boolean,
  seed = 1,
  pinned?: string,
  extra: Extra[] = [],
  evidenceRoot?: string,
  /** The Go module to check. */
  port: string = join(root, "go-port"),
) {
  // Evidence stays with the caller's runs directory (CLI --runs-dir, MCP runsDir); the report names it.
  const base = evidenceRoot ?? tmpdir();
  mkdirSync(base, { recursive: true });
  const dir = mkdtempSync(join(base, "rewa-go-tests-"));
  const finish = (body: Record<string, unknown>) => {
    const result = { ...body, evidence: dir };
    writeFileSync(join(dir, "report.json"), JSON.stringify(result, null, 2));
    return result as Record<string, unknown>;
  };
  let step = "inventory";
  try {
    const { files, digest } = snapshot(root);
    if (pinned && pinned !== digest)
      throw Error(
        "The original source changed since setup. Review changes and rerun setup.",
      );
    const plan = analyze(files);
    if (plan.unresolved.length)
      throw Error("Unresolved exports: " + plan.unresolved.join(", "));
    if (plan.runtime === "http") {
      step = "service discovery";
      const service = httpPlan(files, plan, seed, extra);
      const scenarios = [
        ...service.cli.map((argv) => ({ argv })),
        ...service.requests,
        ...(service.fixture
          ? [
              { disk: service.fixture },
              ...service.restart.map((path) => ({
                method: "GET",
                path,
                origin: "restart",
              })),
            ]
          : []),
      ];
      writeFileSync(
        join(dir, "cases.json"),
        JSON.stringify(scenarios, null, 2),
      );
      function measure(label: string, target?: string) {
        const wd = join(dir, label);
        mkdirSync(wd);
        writeFileSync(
          join(wd, "session.json"),
          JSON.stringify({ root, plan: service, files: [...files], target }),
        );
        call(
          process.execPath,
          worker("http-worker"),
          wd,
          join(wd, "worker.log"),
          150000,
        );
        // Exact numbers: a JSON body with 2^53+1 must not equal one with 2^53.
        const observations = parseExact(
          readFileSync(join(wd, "responses.json"), "utf8"),
        ) as { result: unknown[]; loaded: string[] };
        if (observations.result.length !== scenarios.length)
          throw Error("Incomplete HTTP replay");
        writeFileSync(
          join(dir, label + ".jsonl"),
          lines(
            observations.result.map((value, i) => ({
              api: "cli:" + service.bin,
              id: String(i),
              value,
            })),
          ),
        );
        return observations;
      }
      step = "original service";
      const source = measure("source");
      if (!sameExact(source, measure("repeat")))
        throw Error("Inconsistent source service across two fresh runs");
      const checks = {
        sourceDigest: digest,
        seed,
        mode: "http",
        bin: service.bin,
        entry: service.entry,
        args: service.args,
        cli: service.cli,
        tests: scenarios.length,
        requests: service.requests.length,
        restart: service.restart.length,
        routes: service.routes,
        dependencies: service.dependencies,
        loaded: source.loaded,
        fixture: service.fixture,
      };
      if (snapshot(root).digest !== digest)
        throw Error("Source changed during capture");
      if (!verify)
        return finish({
          ...checks,
          generated: true,
          observed: scenarios
            .flatMap((c, i) => {
              const value = source.result[i] as { status?: number };
              if (
                "argv" in c ||
                "disk" in c ||
                ("method" in c &&
                  (c.method === "HEAD" ||
                    c.method === "OPTIONS" ||
                    c.path === "/" ||
                    c.origin === "static"))
              )
                return [
                  {
                    request: c,
                    expected: JSON.stringify(value).slice(0, 1100),
                  },
                ];
              return [];
            })
            .slice(0, 12),
          next:
            "Implement the complete application and CLI in go-port/cmd/" +
            service.bin +
            ". Write Go tests. Bind to loopback using the requested port. Preserve CLI text, HTTP status, JSON, CORS, content type, HTML visible text and links, persistence and restart. Then run gate on go-port.",
        });
      const target = join(dir, "candidate");
      const { go, hashes, nativePassed, nativeSkipped } = buildCandidate(
        port,
        dir,
        target,
        (at) => (step = at),
      );
      step = "command build";
      const binary = join(
        dir,
        "service" + (process.platform === "win32" ? ".exe" : ""),
      );
      call(
        go,
        ["build", "-o", binary, "./cmd/" + service.bin],
        target,
        join(dir, "build.log"),
      );
      step = "Go service";
      const actual = measure("target", binary);
      const failures = scenarios.flatMap((request, id) =>
        sameExact(source.result[id], actual.result[id])
          ? []
          : [{ id, request, want: source.result[id], got: actual.result[id] }],
      );
      writeFileSync(
        join(dir, "differences.json"),
        JSON.stringify(failures, null, 2),
      );
      if (
        snapshot(root).digest !== digest ||
        !isDeepStrictEqual(
          hashes,
          copyGo(port, join(dir, "recheck")),
        )
      )
        throw Error("Source or candidate changed during replay");
      const brief = (v: unknown) => JSON.stringify(v).slice(0, 900);
      return finish({
        ...checks,
        nativePassed,
        nativeSkipped,
        accepted: !failures.length,
        replayed: actual.result.length,
        differences: failures.length,
        examples: failures
          .slice(0, 6)
          .map(({ id, request, want, got }) => ({
            id,
            request,
            want: brief(want),
            got: brief(got),
          })),
      });
    }
    step = "source";
    if (
      !Array.isArray(extra) ||
      extra.some(
        (r) =>
          !r ||
          typeof r.api !== "string" ||
          !Array.isArray(r.args) ||
          Object.keys(r).length !== 2,
      )
    )
      throw Error("Invalid extra inputs: use {api,args} rows");
    // A changed port also meets inputs that no earlier run showed.
    const types = packageTypes(root, plan.bindings);
    const portSeed = verify ? parseInt(hash(JSON.stringify(goFiles(port))).slice(0, 8), 16) : undefined;
    writeFileSync(
      join(dir, "sources.json"),
      JSON.stringify({ files: [...files], seed, portSeed, extra, params: types.params, near: types.near }),
    );
    const observe = () => {
      call(
        process.execPath,
        worker("oracle"),
        dir,
        join(dir, "source.log"),
        // A busy or slow computer needs far more than the 2 s this takes at rest.
        120000,
      );
      return readFileSync(join(dir, "oracle.json"), "utf8");
    };
    const original = observe();
    if (original !== observe())
      throw Error(
        "The TypeScript package returned inconsistent values on repeated inputs. Pin time or randomness before comparing.",
      );
    const { rows, contracts } = JSON.parse(original) as {
      rows: Case[];
      contracts: { api: string; notCompared?: { calls: number }; oneAnswer?: true; endless?: number }[];
    };
    if (
      !rows.length ||
      plan.exports.some((api) => !rows.some((row) => row.api === api))
    )
      throw Error("Missing observations for a public export");
    // While the port runs, the folder it runs in holds the questions only.
    const tests = JSON.stringify(rows.filter((r) => r.origin !== "cli").map(({ value, own, ...question }) => (verify ? question : { ...question, value })));
    const expected = rows.map(({ api, id, value }) => ({ api, id, value }));
    // The same rows with every number kept as its exact token, for comparison.
    const exactRows = (parseExact(original) as { rows: Case[] }).rows;
    writeFileSync(join(dir, "cases.json"), tests);
    const commands = rows.filter((r) => r.origin === "cli").map(({ value, own, ...question }) => question);
    if (commands.length > 0) writeFileSync(join(dir, "cli-cases.json"), JSON.stringify(commands));
    const showAnswers = () => {
      writeFileSync(join(dir, "oracle.json"), original);
      writeFileSync(join(dir, "source.jsonl"), lines(expected));
    };
    if (verify) rmSync(join(dir, "oracle.json"));
    else showAnswers();
    const template = readFileSync(
      new URL(
        "../../templates/port-project/compare_test.go.tmpl",
        import.meta.url,
      ),
      "utf8",
    );
    const target = join(dir, "candidate");
    const writeSuite = (module: string) => {
      const { targets, errors } = goNames(target, plan.bindings);
      const go = (list: [string, string][]): string => list.map(([name, id]) => `${JSON.stringify(name)}: target.${id},`).join("\n");
      writeFileSync(
        join(dir, "generated_test.go"),
        template
          .replace("__MODULE__", module)
          .replace("__BINDINGS__", () => go([...targets]))
          .replace("__ERRORS__", () => go(errors.map((e) => [e, e]))),
      );
      const major = /\/v([2-9]|[1-9]\d+)$/.exec(module)?.[1] ?? "0";
      writeFileSync(
        join(dir, "go.mod"),
        `module rewa.local/observer\n\ngo ${goLine(join(dir, "candidate", "go.mod"))}\nrequire ` +
          module +
          " v" +
          major +
          ".0.0\nreplace " +
          module +
          " => ./candidate\n",
      );
    };
    writeSuite("example.org/port");
    const summary = {
      sourceDigest: digest,
      seed,
      tests: rows.length,
      publicEntries: plan.exports.length + plan.bins.length,
      supplied: extra.length,
      literalCalls: rows.filter((r) => r.origin === "test-literal").length,
      notCompared: Object.fromEntries(contracts.flatMap((c) => (c.notCompared ? [[c.api, c.notCompared.calls]] : []))),
      leftOut: types.leftOut,
      oneAnswer: contracts.filter((c) => c.oneAnswer).map((c) => c.api),
      endless: Object.fromEntries(contracts.flatMap((c) => (c.endless === undefined ? [] : [[c.api, c.endless]]))),
      enums: (plan.enums ?? []).map((e) => e.api),
      errors: (plan.errors ?? []).map((e) => e.api),
      approximate: plan.exports.filter((api) => types.near[api]?.approximate === true),
      entries: plan.entries,
    };
    if (!verify)
      return finish({
        ...summary,
        generated: true,
        contracts,
        next: "Write the implementation in go-port/ now. Your exported Go names must match go. Then run gate on go-port.",
      });
    const { go, hashes, module, nativePassed, nativeSkipped } = buildCandidate(
      port,
      dir,
      target,
      (at) => (step = at),
    );
    writeSuite(module);
    step = "generated tests";
    let failed = "";
    try {
      call(go, ["test", "-count=1", `-coverpkg=${module}/...`, "-coverprofile=cover.out", "."], dir, join(dir, "generated.log"));
    } catch (e) {
      failed = (e as Error).message;
    }
    showAnswers();
    let actual: { api: string; id: string; value: Answer }[];
    try {
      actual = readFileSync(join(dir, "observed.jsonl"), "utf8")
        .trim()
        .split("\n")
        .filter((line) => line !== "")
        .map((line) => parseExact(line) as { api: string; id: string; value: Answer });
    } catch {
      throw Error(failed || "No complete observations from Go");
    }
    const asked = rows.filter((r) => r.origin !== "cli");
    const stoppedAt = failed ? asked[actual.length] : undefined;
    if (stoppedAt)
      throw Error(
        `${stoppedAt.api}(${JSON.stringify(stoppedAt.args).slice(1, -1).slice(0, 400)}) ${/did not return within/.test(failed) ? "did not return within 10 seconds" : "ended the whole program"}; no call after it ran.\n${/did not return within/.test(failed) ? "" : failed}`.trim(),
      );
    // A test that casts counts only when the port has a place for the value.
    const untaken = asked.filter((r, i) => r.origin === UNTYPED && (actual[i]?.value as { adapterError?: unknown } | undefined)?.adapterError !== undefined);
    if (untaken.length > 0) {
      const ids = new Set(untaken.map((r) => r.id));
      actual = actual.filter((a) => !ids.has(a.id));
      for (const list of [rows, exactRows, expected] as { id: string }[][]) list.splice(0, list.length, ...list.filter((r) => !ids.has(r.id)));
      writeFileSync(join(dir, "source.jsonl"), lines(expected));
    }
    let unrun: string[] = [];
    try {
      unrun = neverRan(readFileSync(join(dir, "cover.out"), "utf8"), module);
    } catch {
      // Without a profile the report only lacks this hint.
    }
    for (const bin of plan.bins) {
      step = "cli:" + bin;
      const binary = join(
        dir,
        "bin-" + bin + (process.platform === "win32" ? ".exe" : ""),
      );
      call(
        go,
        ["build", "-o", binary, "./cmd/" + bin],
        target,
        join(dir, bin + "-build.log"),
      );
      for (const c of rows.filter((row) => row.api === step)) {
        const child = spawnSync(binary, c.args as string[], {
          cwd: dir,
          env: environment(),
          encoding: "utf8",
          windowsHide: true,
          timeout: 15000,
          input: "",
        });
        if (child.status === null)
          throw Error("Could not run " + step + ": " + child.error?.message);
        actual.push({
          api: c.api,
          id: c.id,
          value: {
            exit: child.status,
            stdout: child.stdout,
            stderr: child.stderr,
          },
        });
      }
    }
    writeFileSync(join(dir, "target.jsonl"), lines(actual));
    const authored = authoredMessages(root, plan.entry);
    const undefinedOnly = new Set(types.undefinedOnly);
    const mismatches = rows.flatMap((r, i) =>
      actual[i]?.id === r.id && sameAnswer(utf8(exactRows[i].value) as Answer, actual[i].value, authored, r.own, { undefinedOnly: undefinedOnly.has(r.api), approximate: types.near[r.api]?.approximate === true })
        ? []
        : [
            {
              api: r.api,
              member: r.member,
              id: r.id,
              args: r.args,
              want: r.value,
              got: actual[i]?.value,
            },
          ],
    );
    writeFileSync(join(dir, "mismatches.json"), JSON.stringify(mismatches.map((r) => r.id)));
    const seen = new Set<string>();
    const examples = mismatches
      .filter((r) => {
        if (seen.has(r.api)) return false;
        seen.add(r.api);
        return true;
      })
      .slice(0, 10);
    for (const r of mismatches)
      if (examples.length < 6 && !examples.includes(r)) examples.push(r);
    const accepted =
      !failed && !mismatches.length && actual.length === rows.length;
    if (
      readFileSync(join(dir, "cases.json"), "utf8") !== tests ||
      snapshot(root).digest !== digest
    )
      throw Error("Source or generated cases changed during replay");
    if (
      !isDeepStrictEqual(
        hashes,
        copyGo(port, join(dir, "recheck")),
      )
    )
      throw Error("Candidate changed during replay");
    const apis: Record<string, { cases: number; differences: number }> = {};
    for (const r of rows) (apis[r.api] ??= { cases: 0, differences: 0 }).cases++;
    for (const r of mismatches) apis[r.api].differences++;
    return finish({
      ...summary,
      tests: rows.length,
      notCompared: Object.fromEntries([...new Set(untaken.map((r) => r.api))].map((api) => [api, untaken.filter((r) => r.api === api).length])),
      accepted,
      apis,
      nativePassed,
      nativeSkipped,
      replayed: actual.length,
      differences: mismatches.length,
      examples,
      ...(unrun.length > 0 && { neverRan: unrun }),
      ...(!accepted && {
        reason: mismatches.length > 0 ? `${mismatches.length} of ${rows.length} calls give another result than the original` : failed.slice(0, 900) || "Unexpected observation count",
      }),
    });
  } catch (e) {
    return finish({
      accepted: false,
      step,
      reason: (e as Error).message.slice(0, 6200),
    });
  }
}

export function projectTool(
  cwd: string,
  trust: { root: string; digest: string },
  name: string,
  args: unknown,
  runsDir?: string,
): ToolOutcome {
  const invalid: ToolOutcome = {
    result: { tool: name, status: "denied", accepted: false },
    actions: [],
    ignoredApprovalFields: [],
  };
  if (
    args !== undefined &&
    (!args ||
      typeof args !== "object" ||
      Array.isArray(args) ||
      Object.keys(args).length)
  ) {
    invalid.result.status = "invalid arguments";
    return invalid;
  }
  if (realpathSync(cwd) !== trust.root || !projectTools.some((k) => k === name))
    return invalid;
  const report = runPort(cwd, name === "verify_go_port", 1, trust.digest, [], runsDir);
  const ok = report.accepted === true || report.generated === true;
  return {
    result: { tool: name, status: ok ? "ok" : "error", ...report },
    ignoredApprovalFields: [],
    actions: [
      {
        action: name + " in trusted checkout",
        kind: "exec",
        decision: "allowed",
        ruleId: "setup-go-project",
      },
    ],
  };
}
