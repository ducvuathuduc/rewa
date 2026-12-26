// Default registry smoke test (task 13.1; Requirements 2.6, 9.1, 11.1).
import { describe, expect, it } from "vitest";
import { CANONICAL_TAGS } from "../../src/engine/canonical.js";
import { P0_PAIRS } from "../../src/bench/task-set.js";
import { P0_PAIR_NAMES, createDefaultRegistry, defaultPairs } from "../../src/adapters/index.js";
import type { AdapterPair, SourceAdapter, TargetAdapter } from "../../src/adapters/types.js";
import { fixturePair } from "../helpers/fixture-adapters.js";

describe("default registry (task 13.1)", () => {
  it("keeps the four benchmark P0 pairs first, then Rust and Rattle, then every pair of the language kits", () => {
    const reg = createDefaultRegistry();
    expect(P0_PAIR_NAMES).toEqual(["typescript->go", "python->go", "javascript->typescript", "python->typescript"]);
    expect(P0_PAIR_NAMES).toEqual([...P0_PAIRS]);
    const names = reg.names();
    expect(names.slice(0, 8)).toEqual([...P0_PAIR_NAMES, "typescript->rust", "python->rust", "typescript->rattle", "python->rattle"]);
    expect(new Set(names).size).toBe(names.length);
    const languages = ["java", "kotlin", "csharp", "php", "ruby", "dart"];
    for (const pair of ["go->typescript", "go->rust", "go->python", "go->dart", "dart->go"]) expect(names).toContain(pair);
    for (const l of languages) for (const pair of [`typescript->${l}`, `python->${l}`, `${l}->typescript`, `${l}->go`, `${l}->python`]) expect(names).toContain(pair);
    expect(names.filter((n) => n.split("->")[0] === n.split("->")[1])).toEqual([]);
  });

  it("gives every pair a full Type_Map, timeout -> timeout, toolchains with install hints, and printable tables", () => {
    const reg = createDefaultRegistry();
    for (const name of reg.names()) {
      const p = reg.get(name);
      expect(p.typeMap.map((r) => r.canonical).sort()).toEqual([...CANONICAL_TAGS].sort());
      expect(p.errorMap).toContainEqual({ source: "timeout", target: "timeout" });
      expect(p.toolchains.some((t) => t.adapter === "source")).toBe(true);
      expect(p.toolchains.some((t) => t.adapter === "target")).toBe(true);
      for (const t of p.toolchains) expect(t.installHint.length).toBeGreaterThan(0);
      if (/^(?:typescript|javascript|python)->/.test(name)) expect(typeof p.scanner).toBe("function");
      const text = reg.tables(name);
      for (const tag of CANONICAL_TAGS) expect(text).toContain(tag);
      for (const row of p.errorMap) expect(text).toContain(row.target);
    }
  });

  it("disposeAll disposes every adapter the factories created, once", () => {
    let disposed = 0;
    const base = fixturePair();
    const counting: AdapterPair = {
      ...base,
      source: (): SourceAdapter => ({ ...base.source(), dispose: () => void disposed++ }),
      target: (): TargetAdapter => ({ ...base.target(), dispose: () => void disposed++ }),
    };
    const reg = createDefaultRegistry([counting]);
    const p = reg.get(base.pair);
    p.source();
    p.target();
    p.target();
    reg.disposeAll();
    expect(disposed).toBe(3);
    reg.disposeAll();
    expect(disposed).toBe(3);
  });

  it("disposeAll works on the real adapters", () => {
    const reg = createDefaultRegistry(defaultPairs());
    for (const name of reg.names()) {
      reg.get(name).source();
      reg.get(name).target();
    }
    expect(() => reg.disposeAll()).not.toThrow();
  });
});
