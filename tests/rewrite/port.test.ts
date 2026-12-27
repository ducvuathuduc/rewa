import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { type Stage, changed, digest, fillStage, keepGood, leaveStage, moduleLists, ownership, portFiles, stageFiles, takeStage, usable, withModules, writeModuleLists } from "../../src/rewrite/port.js";
import { type PackageState, type PlannedPackage, type Rewrite, type State, HOME, newState } from "../../src/rewrite/state.js";
import { project } from "./project.js";

const made: string[] = [];
afterEach(() => made.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })));

/** A rewrite with these packages: the files of each one in the port, and what it uses behind a `<`. */
function rewrite(to: string, packages: Record<string, string>, files: Record<string, string> = {}): Rewrite {
  const root = project(Object.fromEntries(Object.entries(files).map(([f, text]) => [`${to}/${f}`, text])));
  made.push(root);
  mkdirSync(join(root, HOME), { recursive: true });
  const list = Object.entries(packages).map(([id, spec]): PlannedPackage => {
    const [own, uses = ""] = spec.split("<").map((s) => s.trim());
    const words = own!.split(" ");
    const part = words[0] === "outline" ? (words.shift() as "outline") : "code";
    return { id, part, files: words.map((f) => ({ path: `original/${f}`, to: `${to}/${f}`, lines: 10 })), uses: uses.split(" ").filter((u) => u !== ""), usedBy: [] } as unknown as PlannedPackage;
  });
  for (const p of list) p.usedBy = list.filter((q) => q.uses.includes(p.id)).map((q) => q.id);
  return { root, dir: join(root, HOME), port: join(root, to), plan: { to, out: to, name: "shop", packages: list, unread: [] } as unknown as Rewrite["plan"] };
}
const pack = (r: Rewrite, id: string): PlannedPackage => r.plan.packages.find((p) => p.id === id)!;
const write = (r: Rewrite, file: string, text: string): void => {
  mkdirSync(join(r.port, file, ".."), { recursive: true });
  writeFileSync(join(r.port, file), text);
};
/** Stores the files of a package as the version that passed. */
const passed = (r: Rewrite, state: State, id: string, files: string[]): PackageState => (state[id] = { ...newState(), status: "passed", ...keepGood(r, pack(r, id), r.port, files) });
const fresh = (r: Rewrite): State => Object.fromEntries(r.plan.packages.map((p) => [p.id, newState()]));

describe("whose file it is", () => {
  it("gives a file without a plan to the package whose file begins its name", () => {
    const r = rewrite("rust", { cart: "src/shop/cart.rs", items: "src/shop/cart_items.rs", list: "src/shop/mod.rs" });
    const owner = ownership(r);
    const of = (f: string): string | undefined => owner(f)?.id;
    expect(["src/shop/cart.rs", "src/shop/cart_total.rs", "src/shop/cart/total.rs", "src/shop/cart_items_test.rs", "src/shop/mod.rs"].map(of)).toEqual(["cart", "cart", "cart", "items", "list"]);
    expect(["src/shop/carts.rs", "src/shop/other.rs", "Cargo.toml", "src/lib.rs", "src/shop/cart/mod.rs"].map(of)).toEqual([undefined, undefined, undefined, undefined, undefined]);
    const java = ownership(rewrite("java", { cart: "src/main/java/shop/Cart.java" }));
    expect(["src/main/java/shop/CartLine.java", "src/main/java/shop/Cartridge.java"].map((f) => java(f)?.id)).toEqual(["cart", undefined]);
  });
});

describe("module lists", () => {
  it("names every file of a folder that Rust only finds through a list", () => {
    const files = new Set(["Cargo.toml", "src/main.rs", "src/bin/admin.rs", "src/money/round.rs", "src/cart.rs", "src/cart/item.rs", "src/deep/er/x.rs", "src/notes.txt"]);
    expect(Object.fromEntries(moduleLists("rust", files))).toEqual({ "src/lib.rs": ["cart", "deep", "money"], "src/money/mod.rs": ["round"], "src/cart.rs": ["item"], "src/deep/mod.rs": ["er"], "src/deep/er/mod.rs": ["x"] });
    expect([...moduleLists("python", new Set(["shop/cart/total.py", "setup.py"])).keys()]).toEqual(["shop/cart/__init__.py", "shop/__init__.py"]);
    expect(moduleLists("go", new Set(["cart/cart.go"])).size).toBe(0);
  });

  it("adds what is missing and leaves everything else in the file", () => {
    expect(withModules("", ["a", "b"], false)).toBe("pub mod a;\npub mod b;\n");
    expect(withModules("//! The shop.\n#![allow(dead_code)]\n\nuse std::fmt;\n", ["a"], false)).toBe("//! The shop.\n#![allow(dead_code)]\n\npub mod a;\nuse std::fmt;\n");
    expect(withModules("mod a;\npub(crate) mod r#type;\n\nfn x() {}\n", ["a", "b", "type"], false)).toBe("mod a;\npub(crate) mod r#type;\npub mod b;\n\nfn x() {}\n");
    expect(withModules("pub mod a;\npub mod b;\nfn x() {}\n", ["b"], true)).toBe("pub mod b;\nfn x() {}\n");
    // Whoever wrote where the module is, or when it counts, meant it.
    expect(withModules("#[cfg(test)]\nmod checks;\n", ["a"], true)).toBe("#[cfg(test)]\nmod checks;\npub mod a;\n");
  });

  it("writes them into the port, but not into a file that somebody else is writing", () => {
    const r = rewrite("rust", { round: "src/money/round.rs", cart: "src/cart.rs", item: "src/cart/item.rs" }, { "src/money/round.rs": "", "src/cart/item.rs": "" });
    writeModuleLists(r, new Set());
    // cart.rs is the list of its folder, and its writer has not begun.
    expect(portFiles(r)).toEqual(["src/cart/item.rs", "src/lib.rs", "src/money/mod.rs", "src/money/round.rs"]);
    expect(readFileSync(join(r.port, "src/lib.rs"), "utf8")).toBe("pub mod cart;\npub mod money;\n");
    write(r, "src/cart.rs", "pub struct Ca");
    writeModuleLists(r, new Set(["src/cart.rs"]));
    expect(readFileSync(join(r.port, "src/cart.rs"), "utf8")).toBe("pub struct Ca");
    write(r, "src/cart.rs", "pub struct Cart;\n");
    writeModuleLists(r, new Set());
    expect(readFileSync(join(r.port, "src/cart.rs"), "utf8")).toBe("pub mod item;\npub struct Cart;\n");
  });
});

describe("the version that passed", () => {
  it("tells whether a package has other files now", () => {
    const r = rewrite("rust", { cart: "src/cart.rs" }, { "src/cart.rs": "pub fn total() -> i64 { 1 }\n" });
    const state = fresh(r);
    const s = passed(r, state, "cart", ["src/cart.rs"]);
    const now = (): boolean => changed(r, pack(r, "cart"), s);
    expect(now()).toBe(false);
    // The same text at another time, and the lines that REWA adds.
    utimesSync(join(r.port, "src/cart.rs"), new Date(), new Date(Date.now() + 5_000));
    expect(now()).toBe(false);
    write(r, "src/cart.rs", "pub mod item;\npub fn total() -> i64 { 1 }\n");
    expect(now()).toBe(false);
    write(r, "src/cart.rs", "pub fn total() -> i64 { 2 }\n");
    expect(now()).toBe(true);
    rmSync(join(r.port, "src/cart.rs"));
    expect(now()).toBe(true);
    expect([...usable(r, state)]).toEqual(["cart"]);
  });

  it("is what the others build with, also when only a module became public", () => {
    const r = rewrite("rust", { text: "src/lib.rs src/text.rs", tool: "src/bin/tool.rs < text" });
    const state: State = {};
    write(r, "src/text.rs", "pub fn a() {}\n");
    write(r, "src/lib.rs", "mod text;\n");
    passed(r, state, "text", ["src/lib.rs", "src/text.rs"]);
    write(r, "src/lib.rs", "pub mod text;\n");
    write(r, "src/bin/tool.rs", "fn main() { text::text::a() }\n");
    passed(r, state, "text", ["src/lib.rs", "src/text.rs"]);
    expect(readFileSync(stageFiles(r, pack(r, "tool")).files.get("src/lib.rs")!, "utf8")).toBe("pub mod text;\n");
  });

  it("does not take a file for checked that was changed while the check ran", () => {
    const r = rewrite("go", { cart: "cart/cart.go" }, { "cart/cart.go": "package cart // new\n" });
    const copy = project({ "cart/cart.go": "package cart // old\n" });
    made.push(copy);
    const kept = keepGood(r, pack(r, "cart"), copy, ["cart/cart.go"]);
    expect(kept.hash).toBe(digest(copy, ["cart/cart.go"]));
    expect(changed(r, pack(r, "cart"), { ...newState(), status: "passed", ...kept })).toBe(true);
    expect(readFileSync(join(r.dir, "good/cart/cart/cart.go"), "utf8")).toBe("package cart // old\n");
  });
});

describe("the copy a check builds in", () => {
  const staged = (r: Rewrite, stage: Stage): Record<string, string> => Object.fromEntries((readdirSync(stage.port, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name))).map((f) => [f.slice(stage.port.length + 1).replaceAll("\\", "/"), readFileSync(f, "utf8")]).sort());
  const fill = (r: Rewrite, stage: Stage, id: string, without?: Set<string>): Record<string, string> => {
    expect(fillStage(r, stage, stageFiles(r, pack(r, id), without).files)).toBe(true);
    return staged(r, stage);
  };

  it("has the own files as they are, the good version of the others and never what somebody is just writing", () => {
    const r = rewrite("rust", { round: "src/money/round.rs", labels: "src/names/labels.rs", cart: "src/cart/cart.rs < round", report: "src/report.rs < cart labels" }, {
      "Cargo.toml": "[package]\n", "src/money/round.rs": "// round 1\n", "src/names/labels.rs": "// half a fi", "src/cart/cart.rs": "// cart\n", "src/cart/cart_lines.rs": "// lines\n", "src/report.rs": "// report\n",
    });
    const state = fresh(r);
    passed(r, state, "round", ["src/money/round.rs"]);
    passed(r, state, "report", ["src/report.rs"]);
    write(r, "src/money/round.rs", "// round 2, not checked yet");
    writeModuleLists(r, new Set());
    const stage = takeStage(r);
    // report uses cart, so its version says nothing about this one; labels has none.
    const files = {
      "Cargo.toml": "[package]\n", "src/cart/cart.rs": "// cart\n", "src/cart/cart_lines.rs": "// lines\n", "src/cart/mod.rs": "pub mod cart;\npub mod cart_lines;\n",
      "src/lib.rs": "pub mod cart;\npub mod money;\n", "src/money/mod.rs": "pub mod round;\n", "src/money/round.rs": "// round 1\n",
    };
    expect(fill(r, stage, "cart")).toEqual(files);
    expect(stageFiles(r, pack(r, "cart")).own).toEqual(["src/cart/cart.rs", "src/cart/cart_lines.rs"]);

    // The next check finds everything in place that is the same: a compiler sees no change there.
    const time = statSync(join(stage.port, "src/money/round.rs")).mtimeMs;
    write(r, "src/cart/cart.rs", "// cart, repaired\n");
    rmSync(join(r.port, "src/cart/cart_lines.rs"));
    const { "src/cart/cart_lines.rs": _gone, ...rest } = files;
    expect(fill(r, stage, "cart")).toEqual({ ...rest, "src/cart/cart.rs": "// cart, repaired\n", "src/cart/mod.rs": "pub mod cart;\n" });
    expect(statSync(join(stage.port, "src/money/round.rs")).mtimeMs).toBe(time);

    // What does not compile and is not used can stay out.
    expect(Object.keys(fill(r, stage, "labels", new Set(["round"])))).toEqual(["Cargo.toml", "src/lib.rs", "src/names/labels.rs", "src/names/mod.rs"]);
    leaveStage(stage);
  });

  it("has the bodies that are written and the outline of the rest", () => {
    const r = rewrite("go", { all: "outline a/a.go a/b.go", a: "a/a.go < all", b: "a/b.go < all" }, { "a/a.go": "a declared", "a/b.go": "b declared" });
    const state = fresh(r);
    passed(r, state, "all", ["a/a.go", "a/b.go"]);
    write(r, "a/a.go", "a written");
    passed(r, state, "a", ["a/a.go"]);
    write(r, "a/b.go", "b written");
    write(r, "a/a.go", "a, just changed");
    const stage = takeStage(r);
    expect(fill(r, stage, "b")).toEqual({ "a/a.go": "a written", "a/b.go": "b written" });
    leaveStage(stage);
  });

  it("belongs to one check at a time, also after a crash", () => {
    const r = rewrite("go", { cart: "cart.go" }, { "cart.go": "package shop\n" });
    const [one, two] = [takeStage(r), takeStage(r)];
    expect([one, two].map((s) => s.dir)).toEqual([join(r.dir, "stage/1"), join(r.dir, "stage/2")]);
    fill(r, one, "cart");
    leaveStage(two);
    // The process of the first one is gone, in the middle of its work.
    writeFileSync(join(one.dir, "lock/owner"), JSON.stringify({ pid: 2 ** 30, on: `${hostname()} ${process.platform}` }));
    rmSync(join(one.dir, "files.json"));
    writeFileSync(join(one.port, "half.go"), "pack");
    const again = takeStage(r);
    expect(again.dir).toBe(one.dir);
    expect(Object.keys(fill(r, again, "cart"))).toEqual(["cart.go"]);
    leaveStage(again);
    expect(existsSync(join(one.dir, "lock"))).toBe(false);
  });

  it("links installed libraries and leaves out what tools made", () => {
    const r = rewrite("typescript", { cart: "src/cart.ts" }, { "package.json": "{}\n", "src/cart.ts": "export {};\n", "node_modules/left-pad/index.js": "1", "dist/cart.js": "old", ".env": "SECRET=1" });
    const stage = takeStage(r);
    fill(r, stage, "cart");
    expect(readFileSync(join(stage.port, "node_modules/left-pad/index.js"), "utf8")).toBe("1");
    expect(readdirSync(stage.port).sort()).toEqual(["node_modules", "package.json", "src"]);
    // The next check of a crashed one removes the copy, and never the libraries behind the link.
    rmSync(join(stage.dir, "files.json"));
    fill(r, stage, "cart");
    expect(readFileSync(join(r.port, "node_modules/left-pad/index.js"), "utf8")).toBe("1");
    leaveStage(stage);
  });
});
