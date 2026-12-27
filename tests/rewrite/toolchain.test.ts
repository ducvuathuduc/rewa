// Every build of a rewrite uses the toolchain that the gate chooses, and one that cannot build is no mistake of the port.

import { describe, expect, it } from "vitest";
import { createDefaultRegistry } from "../../src/adapters/index.js";
import type { AdapterPair, BuildResult } from "../../src/adapters/types.js";
import { answering, opened, written } from "./run.js";

const registry = createDefaultRegistry();
/** The pairs of the default registry, with this answer when their compiler has to show that it builds. */
const probing = (probe: () => string | undefined, built: () => void = () => undefined) =>
  answering({
    get: (name: string): AdapterPair => {
      const pair = registry.get(name);
      const target = (): ReturnType<AdapterPair["target"]> => ((own) => Object.assign(own, { build: ((build) => (dir: string, sig?: never): Promise<BuildResult> => (built(), build(dir, sig)))(own.build.bind(own)) }))(pair.target());
      return { ...pair, target, toolchains: pair.toolchains.map((t) => (t.adapter === "target" ? { ...t, probe: async () => probe() } : t)) };
    },
  });

describe("the compiler of the new language", () => {
  it("is chosen before the first build", async () => {
    const at = await opened("tiny", "typescript");
    written(at, "tiny-typescript", "round");
    const order: string[] = [];
    const a = await at.rewa("check", { package: "round", approve: true }, probing(() => void order.push("choose"), () => void order.push("build")));
    expect(a.exitCode, a.text).toBe(0);
    expect(order[0]).toBe("choose");
    expect(order).toContain("build");
    order.length = 0;
    // Also when no function is compared, because every result still holds: the program is built nevertheless.
    await at.rewa("check", { all: true, approve: true }, probing(() => void order.push("choose")));
    order.length = 0;
    await at.rewa("check", { all: true, approve: true }, probing(() => void order.push("choose")));
    expect(order).toContain("choose");
  });

  it("is what a check names when it cannot build here, and the port is not to be repaired", async () => {
    const at = await opened("tiny", "typescript");
    written(at, "tiny-typescript", "round");
    const broken = probing(() => "tsc cannot link a program (no linker)");
    for (const args of [{ package: "round", approve: true }, { all: true, approve: true }]) {
      const a = await at.rewa("check", args, broken);
      expect(a.exitCode).toBe(3);
      expect(a.text).toContain("nothing was built, because this computer cannot build TypeScript programs now. The port is not the reason:\n");
      expect(a.text).toContain("tsc cannot link a program (no linker)");
      expect(a.text).toMatch(/Then run rewa rewrite check (?:round|--all) --approve again\./);
      expect(a.text).not.toMatch(/(?:fix|repair) these errors/);
    }
    // It is no failed try of the writer.
    expect(at.state().round).toMatchObject({ tries: 0, differs: [] });
  });
});
