import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Plan, type Rewrite, HOME, addNote, changeState, lock, locked, newState, openRewrite, packageOf, readNotes, readState, unlock, writeJson } from "../../src/rewrite/state.js";

let root = "";
const ids = ["money", "cart", "report"];

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "rewa-state-"));
  mkdirSync(join(root, HOME), { recursive: true });
  writeJson(join(root, HOME, "state.json"), Object.fromEntries(ids.map((id) => [id, newState()])));
  writeJson(join(root, HOME, "plan.json"), { schema: "rewa.rewrite/1", to: "go", out: "go", name: "shop", packages: ids.map((id) => ({ id })), unread: [] });
});
afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));

const MACHINE = `${hostname()} ${process.platform}`;
const open = (): Rewrite => openRewrite(root);
const src = (name: string): string => JSON.stringify(pathToFileURL(join(import.meta.dirname, "../../src/rewrite", name)).href);
const TSX = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;

/** Starts a process of its own that runs `code` with the functions of state.ts; `end` waits for it. */
function process_(code: string): { pid: number; end: Promise<number | null>; out: () => string } {
  const child = spawn(process.execPath, ["--import", TSX, "--input-type=module", "-e", `import * as s from ${src("state.ts")}; const r = s.openRewrite(${JSON.stringify(root)}); ${code}`], { stdio: ["ignore", "pipe", "pipe"] });
  let text = "";
  child.stdout.on("data", (d: Buffer) => (text += d.toString()));
  child.stderr.on("data", (d: Buffer) => (text += d.toString()));
  return { pid: child.pid!, end: new Promise((done) => child.on("close", (exit) => done(exit))), out: () => text };
}

describe("the state of a rewrite", () => {
  it("keeps every change of commands that run at the same moment", async () => {
    const runs = [1, 2, 3, 4, 5].map((n) =>
      process_(`for (let i = 0; i < 25; i++) { await s.changeState(r, (state) => { state.money.tries++; state.${ids[n % 3]}.cases++; }); s.readState(r); } s.addNote(r, "note ${n}");`),
    );
    for (const run of runs) expect({ exit: await run.end, out: run.out() }).toEqual({ exit: 0, out: "" });
    const state = readState(open());
    expect(state.money!.tries).toBe(125);
    expect(ids.map((id) => state[id]!.cases)).toEqual([25, 50, 50]);
    expect(readNotes(open()).sort()).toEqual(["note 1", "note 2", "note 3", "note 4", "note 5"]);
    // No lock and no half-written file stays.
    expect(readdirSync(join(root, HOME)).sort()).toEqual(["notes.md", "plan.json", "state.json"]);
  });

  it("goes on at once when the process that held the lock is gone", async () => {
    const run = process_(`s.lock(${JSON.stringify(join(root, HOME, "lock"))}); console.log("held"); setInterval(() => {}, 1000);`);
    while (!run.out().includes("held")) await new Promise((done) => setTimeout(done, 20));
    process.kill(run.pid, "SIGKILL");
    await run.end;
    expect(existsSync(join(root, HOME, "lock"))).toBe(true);
    const started = Date.now();
    await changeState(open(), (s) => void (s.cart!.status = "taken"));
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(readState(open()).cart!.status).toBe("taken");
    expect(readdirSync(join(root, HOME)).sort()).toEqual(["plan.json", "state.json"]);
  });

  it("waits for a lock that is held, and takes over one that is older than a minute", async () => {
    const folder = join(root, HOME, "lock");
    expect(lock(folder, 60_000)).toBe(true);
    expect(lock(folder, 60_000)).toBe(false);
    let done = false;
    const later = locked(join(root, HOME), () => (done = true));
    await new Promise((next) => setTimeout(next, 200));
    expect(done).toBe(false);
    unlock(folder);
    expect(await later).toBe(true);

    // A process of another computer cannot be asked, so only the age counts.
    mkdirSync(folder);
    writeFileSync(join(folder, "owner"), JSON.stringify({ pid: 1, on: "elsewhere linux" }));
    expect(lock(folder, 60_000)).toBe(false);
    const old = new Date(Date.now() - 61_000);
    utimesSync(folder, old, old);
    expect(lock(folder, 60_000)).toBe(true);
    expect(JSON.parse(readFileSync(join(folder, "owner"), "utf8"))).toEqual({ pid: process.pid, on: MACHINE });
    unlock(folder);
  });

  it("frees the lock when a change fails, and stores nothing of it", async () => {
    await expect(changeState(open(), (s) => { s.money!.tries = 9; throw new Error("no"); })).rejects.toThrow("no");
    expect(readState(open()).money!.tries).toBe(0);
    expect(existsSync(join(root, HOME, "lock"))).toBe(false);
  });

  it("is found from a folder inside the project, and says how to start when there is none", () => {
    mkdirSync(join(root, "src/deep"), { recursive: true });
    expect(openRewrite(join(root, "src/deep")).root).toBe(root);
    expect(() => openRewrite(root, join(root, "src"))).toThrow(/no rewrite is open in .*Start one in the folder of the project: rewa rewrite start --to <language>/s);
  });

  it("names the nearest package for a wrong one", () => {
    expect(packageOf(open(), "cart").id).toBe("cart");
    expect(() => packageOf(open(), "carts")).toThrow('this rewrite has no package "carts". Did you mean cart?');
    expect(() => packageOf(open(), "something")).toThrow('"rewa rewrite status --json" lists all of them.');
  });

  it("adds the functions that a later command found", () => {
    writeJson(join(root, HOME, "units.json"), { cart: { units: [{ file: "src/cart.ts", symbol: "total" }] } });
    const { packages } = open().plan as Plan;
    expect(packages.map((p) => p.units)).toEqual([undefined, [{ file: "src/cart.ts", symbol: "total" }], undefined]);
  });

  it("keeps a note on one line", () => {
    addNote(open(), "Errors keep\n  the text of the original ");
    addNote(open(), "Money is an integer of cents");
    expect(readNotes(open())).toEqual(["Errors keep the text of the original", "Money is an integer of cents"]);
  });
});
