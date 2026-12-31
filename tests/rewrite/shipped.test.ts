// What users of a package get: the plan holds that, and names the rest with its reason.

import { rmSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { planRewrite } from "../../src/rewrite/plan.js";
import { MAX_FILES, UNSHIPPED, scanProject } from "../../src/rewrite/scan.js";
import { HOME } from "../../src/rewrite/state.js";
import { project } from "./project.js";
import { QUICK, place } from "./run.js";

const made: string[] = [];
afterEach(() => made.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true })));

/** The files that are planned, and the ones that users do not get. */
async function split(files: Record<string, string>, wanted: string[] = []): Promise<{ planned: string[]; left: string[] }> {
  const root = project(files);
  made.push(root);
  const p = await scanProject(root, [], MAX_FILES, wanted);
  return { planned: p.files.map((f) => f.path), left: p.leftOut.filter((l) => l.why.startsWith(UNSHIPPED)).map((l) => l.path) };
}
const json = (value: object): string => JSON.stringify({ name: "shop", version: "1.0.0", ...value });
const CODE = "module.exports = 1;\n";

describe("a package of npm", () => {
  /** js-yaml: a demo page and its build beside the library, and a second build of the library in dist. */
  const YAML = {
    "package.json": json({ module: "./dist/shop.mjs", exports: { ".": { import: "./dist/shop.mjs", require: "./index.js" }, "./package.json": "./package.json" }, bin: { shop: "bin/shop.js" }, files: ["index.js", "lib/", "bin/", "dist/"] }),
    "index.js": 'module.exports = require("./lib/a");\n',
    "lib/a.js": 'require("../shared/helper");\n',
    "lib/unused.js": CODE,
    "shared/helper.js": 'require("./deep");\n',
    "shared/deep.js": CODE,
    "bin/shop.js": '#!/usr/bin/env node\nrequire("..");\n',
    "support/build_demo.js": '#!/usr/bin/env node\nrequire("shelljs/global");\n',
    "support/pages/start.js": 'require("codemirror");\n',
    "support/pages/more.js": CODE,
  };

  it("plans what package.json ships and what that loads, and names the rest", async () => {
    expect(await split(YAML)).toEqual({ planned: ["bin/shop.js", "index.js", "lib/a.js", "lib/unused.js", "shared/deep.js", "shared/helper.js"], left: ["support/build_demo.js", "support/pages"] });
  });

  it("says nothing about the pictures of a page that nobody gets, and nothing about the lists themselves", async () => {
    const root = project({ ...YAML, "support/pages/index.html": "<p>", "lib/a.css": "a {}", "MANIFEST.in": "include a\n" });
    made.push(root);
    const p = await scanProject(root, [], MAX_FILES, []);
    expect([p.assets, p.unknown]).toEqual([[{ dir: "lib", files: 1 }], []]);
  });

  it("names the file that leaves it out", async () => {
    const why = async (files: Record<string, string>): Promise<string[]> => {
      const root = project(files);
      made.push(root);
      return (await scanProject(root, [], MAX_FILES, [])).leftOut.map((l) => `${l.path} ${/: (\S+) leaves it out/.exec(l.why)?.[1]}`);
    };
    expect(await why({ "package.json": json({ main: "index.js" }), ".npmignore": "x.js\n", "index.js": CODE, "x.js": CODE })).toEqual(["x.js .npmignore"]);
    // pyproject.toml names only the builder here. An empty file is not worth a word.
    expect(await why({ "a/pyproject.toml": '[build-system]\nbuild-backend = "setuptools.build_meta"\n', "a/setup.cfg": "[options]\npackages = b\n", "a/b/__init__.py": "x = 1\n", "a/b/c.py": "x = 1\n", "a/d.py": "x = 1\n", "a/e/__init__.py": "", "a/MANIFEST.in": "exclude b/c.py\n" })).toEqual(["a/b/c.py a/MANIFEST.in", "a/d.py a/setup.cfg"]);
  });

  it("brings back what somebody names, with what it loads", async () => {
    expect((await split(YAML, ["support/pages"])).left).toEqual(["support/build_demo.js"]);
    expect((await split({ ...YAML, "support/build_demo.js": 'require("../extra/tool");\n', "extra/tool.js": CODE }, ["support/build_demo.js"])).left).toEqual(["support/pages"]);
    expect((await split(YAML, [""])).left).toEqual([]);
  });

  it("reads .npmignore where package.json has no list", async () => {
    const files = { "package.json": json({ main: "index.js" }), ".npmignore": "# for us\n/site\n*.local.js\n!keep.local.js\n", "index.js": CODE, "site/page.js": CODE, "lib/site/a.js": CODE, "own.local.js": CODE, "keep.local.js": CODE };
    expect(await split(files)).toEqual({ planned: ["index.js", "keep.local.js", "lib/site/a.js"], left: ["own.local.js", "site/page.js"] });
    // npm reads the list first.
    expect((await split({ ...files, "package.json": json({ main: "index.js", files: ["index.js", "site", "own.local.js", "lib/{site,other}/*.js"] }) })).left).toEqual(["keep.local.js"]);
  });

  it("keeps the source of what a build makes", async () => {
    const built = { "package.json": json({ main: "dist/index.js", files: ["dist"] }), "src/index.ts": "export const a = 1;\n", "src/deep/b.ts": "export const b = 1;\n", "serve.js": CODE };
    expect(await split(built)).toEqual({ planned: ["src/deep/b.ts", "src/index.ts"], left: ["serve.js"] });
    // Nobody says from which files the build makes it.
    expect((await split({ "package.json": json({ main: "distribution/index.js", files: ["distribution"] }), "code/index.ts": "export const a = 1;\n", "other.js": CODE })).left).toEqual([]);
    expect((await split({ "package.json": json({ main: "index.js", bin: { tool: "bin/tool" }, files: ["index.js", "bin"] }), "index.js": CODE, "bin/tool": "#!/usr/bin/env node\nrequire('../other');\n", "other.js": CODE })).left).toEqual([]);
  });

  it("keeps everything of a project that nobody publishes, and what starts it on a server", async () => {
    const app = { "package.json": json({ private: true, main: "index.js", files: ["index.js"] }), "index.js": CODE, "server.js": CODE };
    expect((await split(app)).left).toEqual([]);
    const deployed = { "package.json": json({ main: "index.js", files: ["index.js"] }), "index.js": CODE, "server.js": CODE, "tool.js": CODE, Dockerfile: 'FROM node\nCMD ["node", "server.js"]\n' };
    expect((await split(deployed)).left).toEqual(["tool.js"]);
    // Without a list, npm ships all of it.
    expect((await split({ "package.json": json({ main: "index.js" }), "index.js": CODE, "tool.js": CODE })).left).toEqual([]);
  });

  it("reads each package of a workspace by itself", async () => {
    expect(await split({
      "package.json": '{"private":true,"workspaces":["packages/*"]}', "packages/a/package.json": JSON.stringify({ name: "a", main: "index.js", files: ["index.js"] }), "packages/a/index.js": 'require("b");\n', "packages/a/try.js": CODE,
      "packages/b/package.json": JSON.stringify({ name: "b", main: "index.js", files: ["index.js"] }), "packages/b/index.js": CODE, "packages/b/try.js": CODE, "own.js": CODE,
    })).toEqual({ planned: ["own.js", "packages/a/index.js", "packages/b/index.js"], left: ["packages/a/try.js", "packages/b/try.js"] });
  });

  it("holds what a build makes the shipped files from, wherever that lies", async () => {
    const built = (more: object = {}) => json({ main: "dist/src/index.js", bin: { shop: "dist/bin/shop.js" }, files: ["dist"], ...more });
    const files = { "src/index.ts": "export const a = 1;\n", "bin/shop.ts": '#!/usr/bin/env node\nimport "../src/index.js";\n', "workers/w.ts": "export const w = 1;\n", "try/start.js": CODE };
    const left = async (manifest: string, more: Record<string, string> = {}) => (await split({ "package.json": manifest, ...files, ...more })).left;
    expect(await left(built())).toEqual(["try/start.js", "workers/w.ts"]);
    // What the compiler takes besides, with a comment in its settings as many have it.
    expect(await left(built(), { "tsconfig.json": '{\n  // all of them\n  "include": ["src", "./bin", "workers/**/*"],\n}\n' })).toEqual(["try/start.js"]);
    expect(await left(built(), { "tsconfig.json": '{ "compilerOptions": { "rootDir": "./src" } }' })).toEqual(["try/start.js", "workers/w.ts"]);
    expect(await left(built(), { "tsconfig.json": '{ "compilerOptions": { "noEmit": true } }' })).toEqual(["try/start.js", "workers/w.ts"]);
    // A command made from a file with another name: nobody but the build knows which.
    expect(await left(built({ bin: { shop: "dist/start-shop.js" } }))).toEqual([]);
  });

  it("holds the whole folder, the script for browsers and the folder of commands when the manifest names them", async () => {
    const files = { "index.js": CODE, "browser.js": CODE, "commands/go.js": CODE, "more/a.js": CODE };
    const left = async (more: object) => (await split({ "package.json": json({ main: "index.js", ...more }), ...files })).left;
    for (const all of [".", "./", "/"]) expect(await left({ files: [all] }), all).toEqual([]);
    expect(await left({ files: ["index.js"], browser: "browser.js", directories: { bin: "./commands" } })).toEqual(["more/a.js"]);
  });
});

describe("a package of Python", () => {
  const SETUPTOOLS = '[build-system]\nrequires = ["setuptools"]\nbuild-backend = "setuptools.build_meta"\n[project]\nname = "shop"\n';
  const FILES = { "shop/__init__.py": "from .tax import tax\n", "shop/tax.py": "import helper\ndef tax(): pass\n", "shop/api/__init__.py": "x = 1\n", "helper.py": "y = 1\n", "benchmark.py": 'import shop\nif __name__ == "__main__":\n    print(shop)\n' };
  const left = async (files: Record<string, string>, wanted?: string[]): Promise<string[]> => (await split({ ...FILES, ...files }, wanted)).left;

  it("plans the packages of pyproject.toml and what they load", async () => {
    expect(await split({ ...FILES, "pyproject.toml": `${SETUPTOOLS}[tool.setuptools]\npackages = ["shop", "shop.api"]\n` })).toEqual({ planned: ["helper.py", "shop/__init__.py", "shop/api/__init__.py", "shop/tax.py"], left: ["benchmark.py"] });
    expect(await left({ "pyproject.toml": `${SETUPTOOLS}[tool.setuptools]\npackages = ["shop"]\npy-modules = ["benchmark"]\n` })).toEqual(["shop/api/__init__.py"]);
    expect(await left({ "pyproject.toml": `${SETUPTOOLS}[tool.setuptools.packages.find]\ninclude = ["shop*"]\nexclude = ["shop.api*"]\n` })).toEqual(["benchmark.py", "shop/api/__init__.py"]);
    expect(await left({ "pyproject.toml": `${SETUPTOOLS}[tool.setuptools]\npackages = ["shop"]\n` }, ["benchmark.py"])).toEqual(["shop/api/__init__.py"]);
  });

  it("reads setup.cfg, setup.py and MANIFEST.in", async () => {
    expect(await left({ "setup.cfg": "[metadata]\nname = shop\n[options]\npackages = find:\n[options.packages.find]\nexclude =\n    shop.api\n    tests*\n" })).toEqual(["benchmark.py", "shop/api/__init__.py"]);
    expect(await left({ "setup.cfg": "[options]\npackages =\n    shop\n    shop.api\n" })).toEqual(["benchmark.py"]);
    expect(await left({ "setup.py": "from setuptools import setup, find_packages\nsetup(name='shop', packages=find_packages(exclude=['shop.api', 'tests']))\n" })).toEqual(["benchmark.py", "shop/api/__init__.py"]);
    expect(await left({ "setup.py": "from setuptools import setup\nsetup(name='shop', packages=['shop',\n  'shop.api'])\n", "MANIFEST.in": "include README.md\nrecursive-exclude shop/api *.py\nexclude nothing.py\n" })).toEqual(["benchmark.py", "shop/api/__init__.py"]);
    const lib = { "setup.py": 'from setuptools import setup\nsetup(name="one", py_modules=["one"], package_dir={"": "lib"})\n', "lib/one.py": "a = 1\n", "lib/two.py": "b = 1\n", "lib/pack/c.py": "c = 1\n" };
    expect(await split(lib)).toEqual({ planned: ["lib/one.py"], left: ["lib/pack/c.py", "lib/two.py"] });
  });

  it("knows how the other builders find a package", async () => {
    const backend = (name: string, more = ""): Record<string, string> => ({ "pyproject.toml": `[build-system]\nrequires = ["${name}"]\nbuild-backend = "${name}"\n[project]\nname = "Shop"\n${more}` });
    expect(await left(backend("hatchling.build"))).toEqual(["benchmark.py"]);
    expect(await left(backend("hatchling.build", '[tool.hatch.build.targets.wheel]\npackages = ["shop"]\nexclude = ["shop/api"]\n'))).toEqual(["benchmark.py", "shop/api/__init__.py"]);
    expect(await left(backend("poetry.core.masonry.api", '[tool.poetry]\nname = "x"\npackages = [{ include = "shop" }, { include = "benchmark.py" }]\n'))).toEqual([]);
    expect(await left(backend("flit_core.buildapi"))).toEqual(["benchmark.py"]);
  });

  it("leaves nothing out when nobody says what is shipped", async () => {
    expect(await left({})).toEqual([]);
    expect(await left({ "pyproject.toml": SETUPTOOLS })).toEqual([]);
    expect(await left({ "setup.py": "from setuptools import setup\nsetup(name='shop', packages=PACKAGES)\n" })).toEqual([]);
    expect(await left({ "pyproject.toml": "[tool.black]\nline-length = 100\n" })).toEqual([]);
    expect(await left({ "pyproject.toml": "[build-system\n" })).toEqual([]);
    expect(await left({ "pyproject.toml": `${SETUPTOOLS}[tool.setuptools]\npackages = ["shop", "shop.api"]\n`, Procfile: "web: python benchmark.py\n" })).toEqual([]);
  });

  it("holds the scripts that become commands, and everything when setup.py works out a list", async () => {
    const files = { "shop/__init__.py": "A = 1\n", "bin/tool.py": "import shop\n", "more/__init__.py": "B = 1\n", "speed.py": "import shop\n" };
    const left = async (more: Record<string, string>) => (await split({ ...files, ...more })).left.sort();
    const other = ["more/__init__.py", "speed.py"];
    expect(await left({ "setup.py": "from setuptools import setup\nsetup(name='shop', packages=['shop'], scripts=['bin/tool.py'])\n" })).toEqual(other);
    expect(await left({ "setup.py": "from setuptools import setup\nsetup()\n", "setup.cfg": "[metadata]\nname = shop\n[options]\npackages = shop\nscripts =\n    bin/tool.py\n" })).toEqual(other);
    expect(await left({ "pyproject.toml": "[build-system]\nrequires = ['setuptools']\nbuild-backend = 'setuptools.build_meta'\n[project]\nname = 'shop'\n[tool.setuptools]\npackages = ['shop']\nscript-files = ['bin/tool.py']\n" })).toEqual(other);
    for (const list of ["packages=['shop'] + find_packages('more')", "packages=['shop'], scripts=glob('bin/*')", "packages=names"]) expect(await left({ "setup.py": `from setuptools import setup, find_packages\nnames = ['shop']\nsetup(name='shop', ${list})\n` }), list).toEqual([]);
    expect(await left({ "setup.py": "from setuptools import setup\npackages = ['shop']\npackages.append('more')\nsetup(name='shop', packages=packages)\n" })).toEqual([]);
  });
});

describe("the pages of an app", () => {
  /** OpenCode: a desktop app whose window loads its texts and helpers. */
  const APP = {
    "package.json": '{"name":"desk","private":true,"main":"./out/main.js","devDependencies":{"electron":"1"}}',
    "src/main/index.ts": 'import { label } from "../both/label";\nimport "./menu";\n', "src/main/menu.ts": "export const m = 1;\n",
    "src/both/label.ts": "export const label = 1;\n",
    "src/renderer/index.html": '<!doctype html><script id="a" src="./theme.js"></script><script src="./start.ts" type="module"></script><script src="https://x.test/a.js"></script>',
    "src/renderer/start.ts": 'import "./window";\n',
    "src/renderer/window.tsx": 'import { t } from "./i18n";\nimport { label } from "../both/label";\nexport const w = 1;\n',
    "src/renderer/i18n/index.ts": 'export { en } from "./en";\nexport const t = 1;\n', "src/renderer/i18n/en.ts": 'import "./index";\nexport const en = 1;\n',
    // Nothing loads it.
    "src/renderer/old.ts": 'import { t } from "./i18n";\nexport const o = t;\n',
    "src/preload/index.ts": "export const p = 1;\n",
  };
  const plan = async (files: Record<string, string>, o: { pages?: boolean; only?: string[] } = {}): Promise<{ files: string[]; stays: string[] }> => {
    const root = project(files);
    made.push(root);
    const p = planRewrite(await scanProject(root, [], MAX_FILES, o.only ?? []), { to: "rust", out: "rust", ...o });
    return { files: p.packages.flatMap((x) => x.files.map((f) => f.path)).sort(), stays: p.stays.map((s) => `${s.path} ${s.files}: ${s.why}`) };
  };
  const PROGRAM = ["src/both/label.ts", "src/main/index.ts", "src/main/menu.ts", "src/preload/index.ts"];

  it("keep the scripts that only they load", async () => {
    expect(await plan(APP)).toEqual({ files: PROGRAM, stays: ["src/renderer 4: only the pages load these scripts", "src/renderer/window.tsx 1: draws pages in the browser"] });
  });

  it("come back with --pages, and their scripts with their folder", async () => {
    expect((await plan(APP, { pages: true })).files).toHaveLength(9);
    expect((await plan(APP, { only: ["src/renderer"] })).files).toEqual(["src/renderer/i18n/en.ts", "src/renderer/i18n/index.ts", "src/renderer/old.ts", "src/renderer/start.ts"]);
    expect((await plan(APP, { only: ["src"] })).files).toEqual(PROGRAM);
  });

  it("keep them too when the app has a server of its own", async () => {
    expect((await plan({ ...APP, "src/main/index.ts": `${APP["src/main/index.ts"]}import { createServer } from "node:http";\ncreateServer().listen(1);\n` })).files).toEqual(PROGRAM);
  });

  it("leave the source of a library in the plan when they only show it", async () => {
    const files = { "index.html": '<script type="module" src="/src/index.ts"></script>\n', "src/index.ts": 'export { parse } from "./parse.js";\n', "src/parse.ts": "export const parse = 1;\n" };
    const planned = async (manifest: object): Promise<string[]> => {
      const root = project({ "package.json": json({ devDependencies: { vite: "5", vue: "3" }, ...manifest }), ...files });
      made.push(root);
      return planRewrite(await scanProject(root), { to: "rust", out: "rust" }).packages.flatMap((p) => p.files.map((f) => f.path)).sort();
    };
    for (const main of ["dist/index.js", "dist/shop.js"]) expect(await planned({ main }), main).toEqual(["src/index.ts", "src/parse.ts"]);
    // An app with pages alone.
    expect(await planned({ private: true })).toEqual([]);
  });

  it("are no reason in a project without an app", async () => {
    // A program for the terminal that draws with the same kind of files.
    expect((await plan({ "package.json": '{"name":"cli","bin":"cli.js","dependencies":{"ink":"1"}}', "cli.tsx": 'import { a } from "./a";\n', "a.ts": "export const a = 1;\n" })).files).toEqual(["a.ts"]);
  });
});

describe("start", () => {
  it("says what users do not get, and how it comes back", async () => {
    const at = place({ "package.json": json({ main: "index.js", bin: "cli.js", files: ["index.js", "cli.js"] }), "index.js": "exports.a = () => 1;\n", "cli.js": 'console.log(require("./index").a());\n', "demo.js": "document.title = 1;\n" });
    const planned = (): string[] => (JSON.parse(at.read(`${HOME}/plan.json`)) as { packages: { files: { path: string }[] }[] }).packages.flatMap((p) => p.files.map((f) => f.path)).sort();
    const a = await at.rewa("start", { to: "rust" }, QUICK);
    expect(a.text).toContain("Not rewritten: demo.js. Users of the package do not get this code: package.json leaves it out, and nothing that is shipped loads it.\n  To rewrite the code that users do not get too: rewa rewrite start --to rust --only .");
    expect(planned()).toEqual(["cli.js", "index.js"]);
    const b = await at.rewa("start", { to: "rust", only: "." }, QUICK);
    expect(b.exitCode, b.text).toBe(0);
    expect(planned()).toEqual(["cli.js", "demo.js", "index.js"]);
  });
});
