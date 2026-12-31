// Files that a program writes into the sandbox `home/` and `tmp/` folders are
// part of the comparison. Names in `home/` count; names in `tmp/` are random
// scratch names, so their content counts instead.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { StoredCase } from "../../src/rewa/app/record.js";
import { recordApp } from "../../src/rewa/app/record.js";
import { replayApp } from "../../src/rewa/app/replay.js";
import { FreshCopies, contentsOf } from "../../src/rewa/app/snapshot.js";

let work: string;
let n = 0;
beforeAll(() => {
  work = mkdtempSync(join(tmpdir(), "rewa-app-home-tmp-"));
});
afterAll(() => rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

interface Project {
  dir: string;
  config: string;
}

/** A project with one case named `save`: `cli.mjs` is the original and `port.mjs` the port. */
function project(source: string, port: string): Project {
  const dir = join(work, `p${++n}`);
  mkdirSync(join(dir, "data"), { recursive: true });
  writeFileSync(join(dir, "data", "in.txt"), "hello\n");
  writeFileSync(join(dir, "cli.mjs"), source);
  writeFileSync(join(dir, "port.mjs"), port);
  writeFileSync(join(dir, "cases.jsonl"), '{"name":"save","args":[],"stdin":""}\n');
  const config = join(dir, "rewa.app.json");
  writeFileSync(config, JSON.stringify({ schema: "rewa.app/1", source: { run: ["node", "cli.mjs"] }, candidate: { run: ["node", "port.mjs"] }, fresh: ["data"], cases: "cases.jsonl" }));
  return { dir, config };
}

const stored = (p: Project, name = "save"): StoredCase =>
  JSON.parse(readFileSync(join(p.dir, ".rewa", "app-record", "cases", `${name}.json`), "utf8")) as StoredCase;

const replay = (p: Project) => replayApp({ configPath: p.config, runsDir: join(work, "runs"), runId: `r${++n}`, extra: 0 });

const short = (text: string): string => createHash("sha256").update(text).digest("hex").slice(0, 12);

describe("effects in the home and temporary folders", () => {
  it("reports a file the original writes in home that the port does not", async () => {
    const source = 'import { writeFileSync } from "node:fs";\nimport { join } from "node:path";\nwriteFileSync(join(process.env.HOME, "out.txt"), "saved\\n");\n';
    const p = project(source, "// writes nothing\n");
    expect(await recordApp({ configPath: p.config })).toMatchObject({ status: "complete", recorded: 1 });
    expect(Object.keys(stored(p).written)).toEqual(["home/out.txt"]);
    const r = await replay(p);
    expect(r).toMatchObject({ decision: "failed" });
    expect(r.cases[0]!.differences).toEqual([
      { field: "written", path: "home/out.txt", witness: "written: home/out.txt (source) vs not written (candidate)" },
    ]);
  });

  it("matches the same temporary content under different random names", async () => {
    const write = (prefix: string): string =>
      `import { randomUUID } from "node:crypto";\nimport { writeFileSync } from "node:fs";\nimport { join } from "node:path";\nwriteFileSync(join(process.env.TMP, ${JSON.stringify(prefix)} + randomUUID() + ".tmp"), "same\\n");\n`;
    const p = project(write("source-"), write("port-"));
    expect(await recordApp({ configPath: p.config })).toMatchObject({ status: "complete", recorded: 1 });
    expect(Object.keys(stored(p).written)).toEqual([`tmp/${short("same\n")}`]);
    expect(await replay(p)).toMatchObject({ decision: "passed", passed: 1 });
  });

  it("reports other temporary content, even under another random name", async () => {
    const write = (prefix: string, text: string): string =>
      `import { randomUUID } from "node:crypto";\nimport { writeFileSync } from "node:fs";\nimport { join } from "node:path";\nwriteFileSync(join(process.env.TMP, ${JSON.stringify(prefix)} + randomUUID() + ".tmp"), ${JSON.stringify(text)});\n`;
    const p = project(write("source-", "one\n"), write("port-", "two\n"));
    expect(await recordApp({ configPath: p.config })).toMatchObject({ status: "complete", recorded: 1 });
    const r = await replay(p);
    expect(r).toMatchObject({ decision: "failed" });
    const written = r.cases[0]!.differences.filter((d) => d.field === "written").map((d) => d.path).sort();
    expect(written).toEqual([`tmp/${short("one\n")}`, `tmp/${short("two\n")}`].sort());
  });
});

describe("fresh copies and the home and temporary folders", () => {
  it("are not reused after home or tmp changed, and are reused unchanged", () => {
    const copies = new FreshCopies({ dir: work, fresh: [] });
    try {
      for (const folder of ["tmp", "home"] as const) {
        const copy = copies.take();
        writeFileSync(join(copy.box[folder], "out.txt"), "x\n");
        copies.giveBack(copy, contentsOf(copy.box));
        expect(existsSync(copy.box.root)).toBe(false);
        const next = copies.take();
        expect(next.box.root).not.toBe(copy.box.root);
        copies.dispose();
        copies.giveBack(next, undefined);
      }
      const kept = copies.take();
      copies.giveBack(kept, kept.before);
      const again = copies.take();
      expect(again.box.root).toBe(kept.box.root);
      // Emptied folders hold the same entries as the fresh sandbox did.
      const after = contentsOf(again.box);
      expect([...after.tree.keys()].sort()).toEqual([...kept.before.tree.keys()].sort());
      for (const [path, state] of kept.before.tree) expect(after.tree.get(path)?.sha256).toBe(state.sha256);
      copies.giveBack(again, after);
    } finally {
      copies.dispose();
    }
  });
});
