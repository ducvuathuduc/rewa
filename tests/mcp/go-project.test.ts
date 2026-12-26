// `--go-project` names one package at one digest: gate may run that package and
// a port inside it, and nothing else, without `--approve`.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { type TwinportMcp, createTwinportMcp } from "../../src/mcp/server.js";
import { snapshot } from "../../src/port-project/analyze.js";

let root: string;
let app: string;
let other: string;
let mcp: TwinportMcp;

const status = async (args: Record<string, unknown>): Promise<unknown> => (await mcp.handleCall("gate", { pair: "typescript->go", ...args })).structuredContent!.status;

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "rewa-go-project-")));
  app = join(root, "app");
  other = join(root, "other");
  for (const dir of [app, other]) {
    mkdirSync(join(dir, "go-port"), { recursive: true });
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "app", version: "1.0.0", main: "index.ts" }));
    writeFileSync(join(dir, "index.ts"), "export const add = (a: number, b: number): number => a + b;\n");
  }
  mcp = createTwinportMcp({ approved: false, cwd: app, runsDir: join(root, "runs"), keyValues: [], log: () => {}, project: { root: app, digest: snapshot(app).digest } });
});

afterAll(async () => {
  await mcp?.close();
  rmSync(root, { recursive: true, force: true });
});

it("lets gate run the package the person agreed to, and no other", async () => {
  expect(await status({ portDir: "go-port" })).not.toBe("approval required");
  expect(await status({ repoRoot: "../other", portDir: "../other/go-port" })).toBe("approval required");
  expect(await status({ portDir: "../other/go-port" })).toBe("approval required");
  expect(await status({ portDir: "." })).toBe("approval required");
  writeFileSync(join(app, "index.ts"), "export const add = (a: number, b: number): number => a - b;\n");
  expect(await status({ portDir: "go-port" })).toBe("approval required");
});
