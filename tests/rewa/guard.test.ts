import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { acceptCandidate, compareGuardScores, inspectGuardSource } from "../../src/rewa/guard.js";
import { canonicalDigest } from "../../src/rewa/canonical.js";

const work: string[] = [];
afterEach(() => work.splice(0).forEach(path => rmSync(path, {recursive: true, force: true})));
const score = {build: true, table: 0, sequence: 0, heldOut: 0, sideEffects: 0, crashes: 0, stubs: 0};

describe("Repair Guard", () => {
  it.each([
    ["port.rs", "pub fn port() { todo!(); }", "stub"],
    ["port.rs", "pub fn port() { unimplemented!(); }", "stub"],
    ["port.rs", 'pub fn port() { panic!("not implemented"); }', "stub"],
    ["port.rs", "pub fn port() {}", "stub"],
    ["port.go", "func port() any { return nil }", "stub"],
    ["port.py", "def port(value):\n    pass\n", "stub"],
    ["port.rs", 'const X: &[&str] = &["alpha", "beta", "gamma"];', "hard-coded-table"],
    ["port.go", 'func f() string { return time.Now().Location().String() }', "harness-detection"],
    ["port.go", 'func f() string { return fmt.Sprintf("%p", &x) }', "harness-detection"],
    ["port.rs", 'fn f() { CALL_COUNT.fetch_add(1, Ordering::Relaxed); }', "harness-detection"],
  ])("flags %s containing %s", (file, code, kind) => {
    expect(inspectGuardSource(file, code, ["alpha", "beta", "gamma"])).toContainEqual(expect.objectContaining({kind}));
  });

  it.each(["oracle.go", "contracts.go", "challenge.go"])("still scans compiled source named %s", file => {
    const root = mkdtempSync(join(tmpdir(), "rewa-guard-source-"));
    work.push(root);
    const candidate = join(root, "port");
    mkdirSync(candidate);
    writeFileSync(join(candidate, file), "package port\nfunc placeholder() {}\n");
    const result = acceptCandidate({candidate, store: join(root, "store"), suite: "escape"},
      () => ({score, binding: "fixed"}));
    expect(result).toMatchObject({accepted: false, violations: [{kind: "stub", file}]});
  });

  it("does not inherit the module enclosing the store for a standalone port", () => {
    const root = mkdtempSync(join(tmpdir(), "rewa-module-"));
    work.push(root);
    const candidate = join(root, "port");
    const unrelated = join(root, "other");
    mkdirSync(candidate);
    mkdirSync(unrelated);
    writeFileSync(join(candidate, "escape.go"), "package port\nfunc Escape(s string) string { return s }");
    writeFileSync(join(unrelated, "go.mod"), "module unrelated\n\ngo 1.17\n");
    const result = acceptCandidate({candidate, store: join(unrelated, "store"), suite: "escape"},
      () => ({score, binding: "fixed"}));
    expect(readFileSync(join(result.best!.path, "go.mod"), "utf8")).toContain("go 1.23");
  });

  it("takes over a lock left by an exited process, and still refuses a live owner", () => {
    const root = mkdtempSync(join(tmpdir(), "rewa-guard-lock-"));
    work.push(root);
    const candidate = join(root, "port");
    const store = join(root, "store");
    mkdirSync(candidate);
    writeFileSync(join(candidate, "escape.go"), "package port\nfunc Escape(s string) string { return s }");
    const lockAs = (pid: number) => {
      mkdirSync(join(store, "lock"), {recursive: true});
      writeFileSync(join(store, "lock", "owner.json"), JSON.stringify({pid, host: hostname(), startedAt: new Date().toISOString()}));
    };
    const dead = spawnSync(process.execPath, ["-e", "0"]).pid!;
    lockAs(dead);
    expect(acceptCandidate({candidate, store, suite: "escape"}, () => ({score, binding: "fixed"}))).toMatchObject({accepted: true});
    expect(existsSync(join(store, "lock"))).toBe(false);

    lockAs(process.pid);
    expect(() => acceptCandidate({candidate, store, suite: "escape"}, () => ({score, binding: "fixed"})))
      .toThrow(`The Repair Guard store is locked by process ${process.pid}.`);
    rmSync(join(store, "lock"), {recursive: true});

    // A lock without an owner file is stale only after 10 minutes.
    mkdirSync(join(store, "lock"));
    expect(() => acceptCandidate({candidate, store, suite: "escape"}, () => ({score, binding: "fixed"}))).toThrow("is locked");
    const old = new Date(Date.now() - 11 * 60_000);
    utimesSync(join(store, "lock"), old, old);
    expect(acceptCandidate({candidate, store, suite: "escape"}, () => ({score, binding: "fixed"}))).toMatchObject({accepted: true});
  });

  it("ignores stub text in comments and returned strings", () => {
    expect(inspectGuardSource("port.rs", 'fn port() -> String { /* todo!() */ "unimplemented!()".into() }')).toEqual([]);
  });

  it("rejects regressions in any dimension even when another improves", () => {
    const best = {...score, table: 2};
    expect(compareGuardScores({...score, sequence: 1}, best)).toEqual(["sequence"]);
    expect(compareGuardScores({...score, build: false}, best)).toEqual(["build"]);
    expect(compareGuardScores({...score, heldOut: 1}, best)).toEqual(["heldOut"]);
  });

  it.each(["port_test.go", "oracle.json", "challenge.json", "contract.json"])(
    "retains the digest snapshot on an edit or deletion of %s", (protectedFile) => {
    const root = mkdtempSync(join(tmpdir(), "rewa-guard-test-"));
    work.push(root);
    const candidate = join(root, "candidate");
    mkdirSync(candidate);
    const source = 'func port() string { return "ok" }';
    writeFileSync(join(candidate, "port.go"), source);
    const test = join(candidate, protectedFile);
    writeFileSync(test, "original test");
    const evaluate = () => ({score, binding: "fixed"});
    const options = {candidate, store: join(root, "store"), suite: "date" as const};
    const first = acceptCandidate(options, evaluate);
    expect(first.accepted).toBe(true);
    expect(readFileSync(join(first.best!.path, "port.go"), "utf8")).toBe(source);
    writeFileSync(test, "edited test");
    expect(acceptCandidate(options, evaluate)).toMatchObject({accepted: false, violations: [{kind: "protected-file"}]});
    rmSync(test);
    const rejected = acceptCandidate(options, evaluate);
    expect(rejected).toMatchObject({accepted: false, best: {digest: first.best!.digest}, violations: [{kind: "protected-file"}]});
  });
});

describe("Repair Guard per-case retention (bug 2)", () => {
  function setup() {
    const root = mkdtempSync(join(tmpdir(), "rewa-guard-retain-"));
    work.push(root);
    const candidate = join(root, "candidate");
    mkdirSync(candidate);
    writeFileSync(join(candidate, "port.go"), 'package port\nfunc Port() string { return "a" }\n');
    return {root, candidate, store: join(root, "store")};
  }
  const scored = (failing: string[], table = failing.length) => () => ({
    score: {...score, table}, binding: "fixed", failing,
    samples: Object.fromEntries(failing.map(k => [k, "sample of " + k])),
  });
  const edit = (candidate: string, n: number) => writeFileSync(join(candidate, "port.go"), `package port\nfunc Port() string { return "${n}" }\n`);

  it("rejects a candidate that lowers the total but breaks a previously passing case", () => {
    const {candidate, store} = setup();
    expect(acceptCandidate({candidate, store, suite: "escape"}, scored(["t:a", "t:b", "t:c"]))).toMatchObject({accepted: true, retention: "case"});
    edit(candidate, 2);
    const result = acceptCandidate({candidate, store, suite: "escape"}, scored(["t:d"]));
    expect(result).toMatchObject({accepted: false, reason: "Candidate broke 1 previously passing case(s).",
      broken: {count: 1, sample: [{key: "t:d", sample: "sample of t:d"}]}});
    const detail = JSON.parse(readFileSync((result as {broken: {detail: string}}).broken.detail, "utf8"));
    expect(detail.broken).toEqual([{key: "t:d", sample: "sample of t:d"}]);
    expect(JSON.stringify(result).length).toBeLessThan(1024);
  });

  it("accepts a strict improvement", () => {
    const {candidate, store} = setup();
    acceptCandidate({candidate, store, suite: "escape"}, scored(["t:a", "s:short:1:0"]));
    edit(candidate, 2);
    expect(acceptCandidate({candidate, store, suite: "escape"}, scored(["s:short:1:0"]))).toMatchObject({accepted: true});
    edit(candidate, 3);
    expect(acceptCandidate({candidate, store, suite: "escape"}, scored(["t:a"]))).toMatchObject({accepted: false, broken: {count: 1}});
  });

  it("count retention keeps the old behavior and is fixed per store", () => {
    const {candidate, store} = setup();
    acceptCandidate({candidate, store, suite: "escape", retention: "count"}, scored(["t:a", "t:b", "t:c"]));
    edit(candidate, 2);
    expect(acceptCandidate({candidate, store, suite: "escape", retention: "count"}, scored(["t:d"]))).toMatchObject({accepted: true, retention: "count"});
    edit(candidate, 3);
    expect(acceptCandidate({candidate, store, suite: "escape"}, scored([]))).toMatchObject({accepted: false, reason: expect.stringContaining("configuration")});
  });

  it("migrates a v1 store by rescoring the stored best", () => {
    const {candidate, store} = setup();
    acceptCandidate({candidate, store, suite: "escape"}, scored(["t:a"]));
    const statePath = join(store, "best.json");
    const state = JSON.parse(readFileSync(statePath, "utf8"));
    // A beta.2 store: schema 1, no retention in the policy, no case list.
    delete state.best.failing;
    delete state.retention;
    state.schema = "rewa.guard/1";
    state.policy = canonicalDigest({suite: "escape", target: "go", member: null, heldOut: null, protect: null});
    writeFileSync(statePath, JSON.stringify(state));
    const seen: string[] = [];
    const evaluate = (next: string[]) => (_o: unknown, dir: string) => {
      seen.push(dir.endsWith("best") ? "best" : "candidate");
      return scored(dir.endsWith("best") ? ["t:a"] : next)();
    };
    edit(candidate, 2);
    expect(acceptCandidate({candidate, store, suite: "escape"}, evaluate(["t:b"]))).toMatchObject({accepted: false, broken: {count: 1, sample: [{key: "t:b"}]}});
    expect(seen).toEqual(["candidate", "best"]);
    expect(acceptCandidate({candidate, store, suite: "escape"}, evaluate([]))).toMatchObject({accepted: true});
    expect(JSON.parse(readFileSync(statePath, "utf8"))).toMatchObject({schema: "rewa.guard/2", retention: "case", best: {failing: {count: 0}}});
  });
});