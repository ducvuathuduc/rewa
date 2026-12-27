import { describe, expect, it } from "vitest";
import { type PlanOptions, circles, planRewrite } from "../../src/rewrite/plan.js";
import type { Part, Project, SourceFile } from "../../src/rewrite/scan.js";

/** `path: "lines, files it uses"`; a `!` behind the lines marks a file a program begins in. */
type Files = Record<string, string>;
const LANGUAGE: Record<string, string> = { ts: "typescript", tsx: "typescript", js: "javascript", jsx: "javascript", py: "python", java: "java", go: "go", rs: "rust", c: "c", h: "c", cs: "csharp" };

function made(files: Files, more: Partial<Project> = {}): Project {
  const list = Object.entries(files).map(([path, spec]): SourceFile => {
    const [, lines, starts, uses] = /^(\d+)(!?)\s*(.*)$/.exec(spec)!;
    return { path, language: LANGUAGE[path.split(".").at(-1)!]!, lines: Number(lines), uses: uses!.split(" ").filter((u) => u !== ""), packages: [], ...(starts === "!" ? { starts: true as const } : {}) };
  });
  return { files: list, tests: [], assets: [], parts: [], leftOut: [], ...more };
}
const plan = (files: Files, o: Partial<PlanOptions> = {}, more?: Partial<Project>) => planRewrite(made(files, more), { to: "go", out: "port", ...o });
/** `wave id [kind]: files < packages it uses` */
const packages = (files: Files, o?: Partial<PlanOptions>, more?: Partial<Project>): string[] =>
  plan(files, o, more).packages.map((p) => `${p.wave} ${p.id}${p.part === "outline" ? " (outline)" : ""}: ${p.files.map((f) => f.path).join(" ")}${p.uses.length > 0 ? ` < ${p.uses.join(" ")}` : ""}`);
const places = (to: string, files: Files, o?: Partial<PlanOptions>, more?: Partial<Project>): Record<string, string> =>
  Object.fromEntries(plan(files, { to, ...o }, more).packages.flatMap((p) => p.files.map((f) => [f.path, f.to.replace(/^port\//, "")])));
const part = (p: Partial<Part>): Part => ({ kind: "library", name: "shop", dir: "", why: "", ...p });

describe("packages of work and their order", () => {
  it("puts every file after the ones it uses, and what is independent into one wave", () => {
    expect(packages({ "a/top.ts": "200 b/left.ts c/right.ts", "b/left.ts": "200 d/base.ts", "c/right.ts": "200 d/base.ts", "d/base.ts": "200" })).toEqual([
      "1 base: d/base.ts",
      "2 left: b/left.ts < base",
      "2 right: c/right.ts < base",
      "3 top: a/top.ts < left right",
    ]);
  });

  it("numbers the packages in the order of work and says who uses them", () => {
    const p = plan({ "a/top.ts": "200 d/base.ts", "d/base.ts": "200" });
    expect(p.packages.map((x) => [x.order, x.id, x.usedBy, x.lines])).toEqual([[1, "base", ["top"], 200], [2, "top", [], 200]]);
    expect(p.waves).toBe(2);
    expect(p.languages).toEqual([{ id: "typescript", files: 2, lines: 400 }]);
  });

  it("keeps files that use each other in one package", () => {
    expect(packages({ "src/node.ts": "200 src/tree.ts", "src/tree.ts": "200 src/node.ts", "src/use.ts": "200 src/tree.ts" })).toEqual(["1 node: src/node.ts src/tree.ts", "2 use: src/use.ts < node"]);
  });

  it("gives a circle that is too much for one agent an outline first, and its bodies side by side", () => {
    expect(packages({ "m/a.ts": "900 m/b.ts", "m/b.ts": "900 m/c.ts", "m/c.ts": "900 m/a.ts base/x.ts", "base/x.ts": "300", "top.ts": "300 m/a.ts" })).toEqual([
      "1 x: base/x.ts",
      "2 m-outline (outline): m/a.ts m/b.ts m/c.ts < x",
      "3 a: m/a.ts < m-outline",
      "3 b: m/b.ts < m-outline",
      "3 c: m/c.ts < m-outline",
      "4 top: top.ts < a b c",
    ]);
  });

  it("keeps one long file whole", () => {
    expect(packages({ "src/huge.ts": "9000", "src/use.ts": "200 src/huge.ts" })).toEqual(["1 huge: src/huge.ts", "2 use: src/use.ts < huge"]);
  });

  it("joins small files of one folder, and small packages with a neighbour, up to 500 lines and never around a third one", () => {
    expect(packages({ "m/a.ts": "100", "m/b.ts": "100", "m/c.ts": "100", "n/d.ts": "100" })).toEqual(["1 m: m/a.ts m/b.ts m/c.ts", "1 d: n/d.ts"]);
    expect(packages({ "m/a.ts": "450", "m/b.ts": "100" })).toEqual(["1 a: m/a.ts", "1 b: m/b.ts"]);
    // `small` uses `big` directly and over `middle`: joined with `big` they would wait for each other.
    expect(packages({ "m/big.ts": "300", "k/middle.ts": "400 m/big.ts", "m/small.ts": "60 m/big.ts k/middle.ts" })).toEqual(["1 big: m/big.ts", "2 middle: k/middle.ts < big", "3 small: m/small.ts < big middle"]);
    // Less than 40 lines join even a full package.
    expect(packages({ "m/a.ts": "490", "m/b.ts": "30 m/a.ts" })).toEqual(["1 m: m/a.ts m/b.ts"]);
  });

  it("never joins files of two modules, because each is read and compared where its manifest is", () => {
    const files: Files = { "libs/shared/go/a/x.go": "60", "libs/shared/go/b/y.go": "60" };
    expect(packages(files, { to: "rust" })).toEqual(["1 go: libs/shared/go/a/x.go libs/shared/go/b/y.go"]);
    const apart = made(files);
    for (const f of apart.files) f.home = f.path.slice(0, -5);
    expect(planRewrite(apart, { to: "rust", out: "port" }).packages.map((p) => p.id)).toEqual(["x", "y"]);
  });

  it("never joins two languages, and names each package once", () => {
    expect(packages({ "x/util.ts": "30", "x/util.py": "30", "y/util.ts": "200", "z/index.ts": "200" }, { to: "rust" })).toEqual(["1 x-util: x/util.py", "1 x-util-2: x/util.ts", "1 y-util: y/util.ts", "1 z-index: z/index.ts"]);
  });

  it("orders thousands of files with long chains and circles without recursion", () => {
    const files: Files = {};
    for (let i = 0; i < 6000; i++) files[`d${i % 50}/f${i}.ts`] = `300 ${i > 0 ? `d${(i - 1) % 50}/f${i - 1}.ts` : ""}`;
    const p = plan(files, { to: "rust" });
    expect(p.waves).toBe(6000);
    expect(circles(["a", "b", "c"], (n) => ({ a: ["b"], b: ["a", "c"], c: [] })[n]!)).toEqual([["c"], ["b", "a"]]);
  });

  it("lists the test that loads the least first", () => {
    const tests = [{ path: "t/all.test.ts", uses: ["a.ts", "b.ts"] }, { path: "t/a.test.ts", uses: ["a.ts"] }];
    expect(plan({ "a.ts": "300", "b.ts": "300" }, {}, { tests }).packages.map((p) => p.tests)).toEqual([["t/a.test.ts", "t/all.test.ts"], ["t/all.test.ts"]]);
  });

  it("puts a main file that names nothing after the parts it finds by annotations", () => {
    expect(packages({ "src/App.java": "250!", "src/web/Page.java": "300 src/db/Store.java", "src/db/Store.java": "300", "other/X.java": "200" })).toEqual(["1 x: other/X.java", "1 store: src/db/Store.java", "2 page: src/web/Page.java < store", "3 app: src/App.java < page"]);
  });
});

describe("what is not rewritten", () => {
  const stays = (files: Files, o?: Partial<PlanOptions>, more?: Partial<Project>): string[] => plan(files, o, more).stays.map((s) => `${s.path} (${s.files}): ${s.why}`);
  it("leaves the pages of the browser, the language itself and everything outside the folder", () => {
    expect(stays({ "web/a.tsx": "9", "web/b.tsx": "9", "srv/c.ts": "9", "x.go": "9" })).toEqual(["web (2): draws pages in the browser", "x.go (1): already go"]);
    expect(stays({ "web/a.ts": "9", "srv/c.ts": "9" }, {}, { parts: [part({ kind: "web", name: "site", dir: "web" }), part({ kind: "service", dir: "srv" })] })).toEqual(["web/a.ts (1): part of the web app site"]);
    expect(stays({ "a/x.ts": "9", "b/y.ts": "9", "ab/z.ts": "9" }, { only: ["a"] })).toEqual([". (2): outside the folder you chose"]);
    const parts = [part({ kind: "command", name: "all" }), part({ kind: "command", name: "one", dir: "k/one" }), part({ kind: "service", name: "api", dir: "k/api" })];
    const kept = (folder: string, begins = "!", only = [folder]): string[] => plan({ "k/one/src/main.ts": `9${begins}`, "k/api/src/x.ts": "9", "src/run.ts": `9${begins}` }, { only }, { parts }).parts.map((p) => p.name);
    // The manifest beside the folder says what a program in it is.
    expect([kept("k/one"), kept("k/one/src"), kept("src"), kept("k"), kept("src", "")]).toEqual([["one"], ["one"], ["all"], ["one", "api"], []]);
    // A language that runs in the browser takes the pages too, and so does --pages.
    expect(stays({ "web/a.jsx": "9" }, { to: "typescript" })).toEqual([]);
    expect(stays({ "web/a.tsx": "9" }, { pages: true })).toEqual([]);
  });
});

describe("a project that is rewritten folder by folder", () => {
  const FILES: Files = { "core/money.ts": "200", "core/tax.ts": "200 core/money.ts", "api/cart.ts": "200 core/money.ts", "api/page.ts": "200 api/cart.ts", "jobs/night.ts": "200 api/cart.ts" };
  const parts = [part({ name: "core", dir: "core" }), part({ name: "api", dir: "api" }), part({ name: "jobs", dir: "jobs" })];
  const rows = (o: Partial<PlanOptions>, files = FILES) => plan(files, o, { parts }).packages.map((p) => [p.wave, p.id, p.files.map((f) => f.to).join(" "), p.uses.join(" "), (p.outside ?? []).map((x) => x.path).join(" ")]);

  it("has the names and places of a plan for the whole project, and says what it uses beyond its folder", () => {
    expect(rows({ only: ["api"] })).toEqual([[1, "cart", "port/api/cart.go", "", "core/money.ts"], [2, "page", "port/api/page.go", "cart", ""]]);
    expect(plan(FILES, { only: ["api"] }, { parts }).languages).toEqual([{ id: "typescript", files: 2, lines: 400 }]);
  });

  it("links a folder with the finished ones when it is added, and changes nothing in them", () => {
    const first = plan(FILES, { only: ["core"] }, { parts });
    // Somebody has changed the original meanwhile: a new small file would join `money` in a new plan.
    const now: Files = { ...FILES, "core/round.ts": "30 core/money.ts", "core/money.ts": "20" };
    expect(rows({ only: ["core", "api"], keep: first.packages }, now)).toEqual([
      [1, "money", "port/core/money.go", "", ""],
      [2, "cart", "port/api/cart.go", "money", ""],
      [2, "round", "port/core/round.go", "money", ""],
      [2, "tax", "port/core/tax.go", "money", ""],
      [3, "page", "port/api/page.go", "cart", ""],
    ]);
    // A file that is gone takes its package with it.
    const { "core/tax.ts": _, ...without } = FILES;
    expect(rows({ only: ["core"], keep: first.packages }, without).map((r) => r[1])).toEqual(["money"]);
  });

  it("takes a circle over the border whole, and keeps its outline when another folder comes", () => {
    const ring: Files = { "a/x.ts": "900 b/y.ts", "b/y.ts": "900 a/x.ts", "b/z.ts": "200", "c/w.ts": "200 b/y.ts" };
    const first = plan(ring, { only: ["a"] });
    expect(first.packages.map((p) => `${p.wave} ${p.id} ${p.part}`)).toEqual(["1 outline outline", "2 x code", "2 y code"]);
    const second = plan(ring, { only: ["a", "c"], keep: first.packages });
    expect(second.packages.map((p) => `${p.wave} ${p.id} < ${p.uses.join(" ")}`)).toEqual(["1 outline < ", "2 x < outline", "2 y < outline", "3 w < x y"]);
  });

  it("plans packages anew that would wait for each other since the original has changed", () => {
    const first = plan({ "a/x.ts": "300", "a/y.ts": "300 a/x.ts" }, { only: ["a"] });
    expect(plan({ "a/x.ts": "300 a/y.ts", "a/y.ts": "300 a/x.ts" }, { only: ["a"], keep: first.packages }).packages.map((p) => p.files.length)).toEqual([2]);
  });
});

describe("a system of several services", () => {
  const FILES: Files = { "web/server.ts": "300! web/cart.ts", "web/cart.ts": "300 shared/text.ts", "price/app.py": "300! price/round.py", "price/round.py": "300", "stock/main.go": "100!", "shared/text.ts": "300" };
  const parts = [part({ kind: "service", name: "web", dir: "web" }), part({ kind: "service", name: "price", dir: "price" }), part({ kind: "command", name: "stock", dir: "stock" })];

  it("finishes one service after the other, the ones that others call first", () => {
    // Without a link the smallest comes first. What a service shares with others comes before it.
    expect(packages(FILES, { to: "rust" }, { parts })).toEqual(["1 stock-main: stock/main.go", "1 text: shared/text.ts", "1 round: price/round.py", "2 price-app: price/app.py < round", "2 cart: web/cart.ts < text", "3 server: web/server.ts < cart"]);
    const links = [{ from: "stock/main.go:3", to: "web/server.ts:9" }];
    expect(plan(FILES, { to: "rust", links }, { parts }).services?.map((s) => [s.name, s.language, s.packages.length])).toEqual([["web", "typescript", 2], ["stock", "go", 1], ["price", "python", 2]]);
  });

  it("names the program of a service after the service, and gives each one its own", () => {
    const at = places("rust", FILES, {}, { parts });
    expect([at["web/server.ts"], at["price/app.py"], at["stock/main.go"]]).toEqual(["src/bin/web.rs", "src/bin/price.rs", "src/bin/stock.rs"]);
  });

  it("is no matter of a project with one program", () => {
    expect(plan({ "a/main.ts": "200!", "b/x.ts": "200" }, {}, { parts: [part({ kind: "command", dir: "a" })] }).services).toBeUndefined();
  });
});

describe("where the new files go", () => {
  const SHOP: Files = { "src/index.ts": "200 src/cart/totalPrice.ts", "src/cart/index.ts": "200", "src/cart/totalPrice.ts": "200", "src/http-client.ts": "200" };
  it.each([
    ["rust", { "src/index.ts": "src/lib.rs", "src/cart/index.ts": "src/cart/mod.rs", "src/cart/totalPrice.ts": "src/cart/total_price.rs", "src/http-client.ts": "src/http_client.rs" }],
    ["go", { "src/index.ts": "index.go", "src/cart/index.ts": "cart/cart.go", "src/cart/totalPrice.ts": "cart/total_price.go", "src/http-client.ts": "http_client.go" }],
    ["python", { "src/index.ts": "shop/__init__.py", "src/cart/index.ts": "shop/cart/__init__.py", "src/cart/totalPrice.ts": "shop/cart/total_price.py", "src/http-client.ts": "shop/http_client.py" }],
    ["java", { "src/index.ts": "src/main/java/Index.java", "src/cart/index.ts": "src/main/java/cart/Cart.java", "src/cart/totalPrice.ts": "src/main/java/cart/TotalPrice.java", "src/http-client.ts": "src/main/java/HttpClient.java" }],
    ["kotlin", { "src/index.ts": "src/main/kotlin/Index.kt", "src/cart/index.ts": "src/main/kotlin/cart/Cart.kt", "src/cart/totalPrice.ts": "src/main/kotlin/cart/TotalPrice.kt", "src/http-client.ts": "src/main/kotlin/HttpClient.kt" }],
    ["csharp", { "src/index.ts": "src/Index.cs", "src/cart/index.ts": "src/Cart/Index.cs", "src/cart/totalPrice.ts": "src/Cart/TotalPrice.cs", "src/http-client.ts": "src/HttpClient.cs" }],
    ["php", { "src/index.ts": "src/Index.php", "src/cart/index.ts": "src/Cart/Index.php", "src/cart/totalPrice.ts": "src/Cart/TotalPrice.php", "src/http-client.ts": "src/HttpClient.php" }],
    ["ruby", { "src/index.ts": "lib/index.rb", "src/cart/index.ts": "lib/cart/index.rb", "src/cart/totalPrice.ts": "lib/cart/total_price.rb", "src/http-client.ts": "lib/http_client.rb" }],
    ["dart", { "src/index.ts": "lib/src/index.dart", "src/cart/index.ts": "lib/src/cart/index.dart", "src/cart/totalPrice.ts": "lib/src/cart/total_price.dart", "src/http-client.ts": "lib/src/http_client.dart" }],
    ["cpp", { "src/index.ts": "src/index.cpp", "src/cart/index.ts": "src/cart/index.cpp", "src/cart/totalPrice.ts": "src/cart/total_price.cpp", "src/http-client.ts": "src/http_client.cpp" }],
    ["c", { "src/index.ts": "src/index.c", "src/cart/index.ts": "src/cart/index.c", "src/cart/totalPrice.ts": "src/cart/total_price.c", "src/http-client.ts": "src/http_client.c" }],
  ])("%s", (to, wanted) => expect(places(to, SHOP, { name: "shop" })).toEqual(wanted));

  it("keeps names and folders for TypeScript", () => {
    expect(places("typescript", { "lib/server/router.js": "200", "lib/server/View.jsx": "200", "lib/index.js": "200" })).toEqual({ "lib/index.js": "src/index.ts", "lib/server/View.jsx": "src/server/View.tsx", "lib/server/router.js": "src/server/router.ts" });
    expect(places("typescript", { "shop/__init__.py": "200", "shop/cart/__init__.py": "200", "shop/cart/total.py": "200", "run.py": "200" })).toEqual({ "run.py": "src/run.ts", "shop/__init__.py": "src/shop/index.ts", "shop/cart/__init__.py": "src/shop/cart/index.ts", "shop/cart/total.py": "src/shop/cart/total.ts" });
    expect(places("typescript", { "shop/__init__.py": "0", "shop/__main__.py": "200! shop/__init__.py shop/a.py", "shop/a.py": "200 shop/__init__.py" })).toEqual({ "shop/__main__.py": "src/main.ts", "shop/a.py": "src/a.ts" });
  });

  it("puts the file a program begins in where the tools of the language look for it", () => {
    const files: Files = { "bin/shop.js": "200! lib/run.js", "lib/run.js": "200", "lib/cart.js": "200" };
    const command = { parts: [part({ kind: "command", name: "shop-tool" })] };
    const start = (to: string): string => places(to, files, { name: "shop" }, command)["bin/shop.js"]!;
    expect(["go", "rust", "python", "csharp", "dart", "php", "ruby"].map(start)).toEqual(["cmd/shop-tool/main.go", "src/main.rs", "shop/__main__.py", "src/Program.cs", "bin/shop_tool.dart", "bin/shop-tool.php", "bin/shop_tool.rb"]);
    const two: Files = { ...files, "bin/admin.js": "200! lib/run.js" };
    expect(["go", "rust", "python"].map((to) => places(to, two, { name: "shop" }, command)).map((p) => [p["bin/shop.js"], p["bin/admin.js"]])).toEqual([["cmd/shop/main.go", "cmd/admin/main.go"], ["src/bin/shop.rs", "src/bin/admin.rs"], ["shop/commands/shop.py", "shop/commands/admin.py"]]);
  });

  it("gives the command of the package the main file, and a script beside it a file and a name of its own", () => {
    const listed = (name: string, file: string, calls?: string): Part => part({ kind: "command", name, file, why: "pyproject.toml lists it as a script", ...(calls === undefined ? {} : { calls }) });
    const files: Files = { "t/__init__.py": "200", "t.py": "200! t/__init__.py", "benchmark.py": "200! t/__init__.py" };
    const own = (to: string, parts: Part[], from = files) => plan(from, { to, name: "t" }, { parts }).packages.flatMap((p) => [...p.files.filter((f) => /^[^/]+$/.test(f.path)), ...(p.starts ?? [])].map((f) => f.to.replace(/^port\//, ""))).sort();
    // The function that starts the command stays in its module, and the script called like the package gets another name.
    const parts = [listed("t", "t/__init__.py", "_main"), part({ kind: "command", name: "benchmark", file: "benchmark.py" })];
    expect(own("rust", parts)).toEqual(["src/bin/benchmark.rs", "src/bin/t_2.rs", "src/main.rs"]);
    expect(own("go", parts)).toEqual(["cmd/benchmark/main.go", "cmd/t-2/main.go", "cmd/t/main.go"]);
    expect(plan(files, { to: "rust", name: "t" }, { parts }).packages.find((p) => p.starts !== undefined)!.starts).toEqual([{ name: "t", from: "t/__init__.py", calls: "_main", to: "port/src/main.rs" }]);
    // The same for a file that package.json lists.
    const node: Files = { "bin/t.js": "200! lib/a.js", "tool.js": "200! lib/a.js", "lib/a.js": "200" };
    expect(places("rust", node, { name: "t" }, { parts: [part({ kind: "command", name: "t", file: "bin/t.js", why: 'package.json lists it under "bin"' })] })).toMatchObject({ "bin/t.js": "src/main.rs", "tool.js": "src/bin/tool.rs" });
  });

  it("keeps the commands of a folder that is rewritten alone", () => {
    const parts = [part({ kind: "command", name: "t", file: "t/__init__.py", calls: "_main", why: "pyproject.toml lists it as a script" }), part({ kind: "command", name: "benchmark", file: "benchmark.py" })];
    const p = plan({ "t/__init__.py": "200", "benchmark.py": "200! t/__init__.py" }, { to: "rust", name: "t", only: ["t"] }, { parts });
    expect([p.parts.map((x) => x.name), p.packages.flatMap((x) => x.starts ?? []).map((x) => x.to)]).toEqual([["t"], ["port/src/main.rs"]]);
  });

  it("changes names that the language keeps for itself", () => {
    expect(places("rust", { "src/type.ts": "200", "src/match/loop.ts": "200", "src/lib/a.ts": "200", "src/b.ts": "200" })).toEqual({ "src/b.ts": "src/b.rs", "src/lib/a.ts": "src/lib_/a.rs", "src/match/loop.ts": "src/match_/loop_.rs", "src/type.ts": "src/type_.rs" });
    expect(places("python", { "src/import.ts": "200", "src/class/a.ts": "200" }, { name: "my-app" })).toEqual({ "src/class/a.ts": "my_app/class_/a.py", "src/import.ts": "my_app/import_.py" });
    expect(places("java", { "src/new/a.ts": "200", "src/b.ts": "200" })).toEqual({ "src/b.ts": "src/main/java/B.java", "src/new/a.ts": "src/main/java/new_/A.java" });
    expect(places("go", { "src/type/a.ts": "200", "src/main/b.ts": "200", "src/c_test.ts": "200", "src/d.windows.ts": "200" })).toEqual({ "src/c_test.ts": "c_test_code.go", "src/d.windows.ts": "d_windows_code.go", "src/main/b.ts": "mains/b.go", "src/type/a.ts": "types/a.go" });
  });

  it("changes the names of folders in which tools keep what they make, because no compiler looks there", () => {
    expect(places("go", { "src/build/a.ts": "200", "src/dist/b.ts": "200", "src/vendor/c.ts": "200", "src/d.ts": "200" })).toEqual({ "src/build/a.ts": "buildcode/a.go", "src/d.ts": "d.go", "src/dist/b.ts": "distcode/b.go", "src/vendor/c.ts": "vendorcode/c.go" });
    expect(places("typescript", { "app/target/a.py": "200", "app/b.py": "200" })).toEqual({ "app/b.py": "src/b.ts", "app/target/a.py": "src/targetcode/a.ts" });
  });

  it("never gives two files one place, also where only the case or the ending differs", () => {
    expect(places("go", { "src/Cart.ts": "200", "src/cart.js": "200", "src/cart.py": "200" })).toEqual({ "src/Cart.ts": "cart.go", "src/cart.js": "cart_js.go", "src/cart.py": "cart_py.go" });
    // Rust takes router.rs and router/mod.rs for the same module.
    expect(places("rust", { "src/router.ts": "200", "src/router/index.ts": "200", "src/router/one.ts": "200" })).toEqual({ "src/router.ts": "src/router.rs", "src/router/index.ts": "src/router/index.rs", "src/router/one.ts": "src/router/one.rs" });
  });

  it("makes one Go package of folders that use each other", () => {
    expect(places("go", { "src/a/x.ts": "300 src/b/y.ts", "src/b/y.ts": "300 src/a/z.ts", "src/a/z.ts": "300", "src/c/w.ts": "300 src/a/x.ts" })).toEqual({ "src/a/x.ts": "a_x.go", "src/a/z.ts": "a_z.go", "src/b/y.ts": "b_y.go", "src/c/w.ts": "c/w.go" });
    expect(places("go", { "src/api/x.ts": "300 src/api/deep/y.ts", "src/api/deep/y.ts": "300 src/api/z.ts", "src/api/z.ts": "300" , "src/o.ts": "300"})).toEqual({ "src/api/deep/y.ts": "api/deep_y.go", "src/api/x.ts": "api/x.go", "src/api/z.ts": "api/z.go", "src/o.ts": "o.go" });
  });

  it("makes one file of a C file and its header, and names a Java package after the original", () => {
    expect(places("rust", { "ini.c": "200 ini.h", "ini.h": "50 ini.c" })).toEqual({ "ini.c": "src/ini.rs", "ini.h": "src/ini.rs" });
    expect(places("cpp", { "ini.c": "200 ini.h", "ini.h": "50 ini.c" })).toEqual({ "ini.c": "src/ini.cpp", "ini.h": "src/ini.hpp" });
    expect(places("kotlin", { "src/main/java/com/acme/shop/Cart.java": "300", "src/main/java/com/acme/shop/tax/Rate.java": "300" })).toEqual({ "src/main/java/com/acme/shop/Cart.java": "src/main/kotlin/com/acme/shop/Cart.kt", "src/main/java/com/acme/shop/tax/Rate.java": "src/main/kotlin/com/acme/shop/tax/Rate.kt" });
    expect(places("go", { "src/main/java/com/acme/shop/Cart.java": "300", "src/main/java/com/acme/shop/tax/Rate.java": "300" })).toEqual({ "src/main/java/com/acme/shop/Cart.java": "cart.go", "src/main/java/com/acme/shop/tax/Rate.java": "tax/rate.go" });
  });
});
