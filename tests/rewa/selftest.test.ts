// `node dist/rewa-cli.js selftest --json` (build first): every plant that
// needs only Node is caught, and a plant is either caught or skipped for a
// missing toolchain, never missed.
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(__dirname, "..", "..");

describe("rewa selftest", () => {
  it("catches every Node-only plant and misses none", () => {
    const r = spawnSync(process.execPath, [join(ROOT, "dist", "rewa-cli.js"), "selftest", "--json"], { cwd: ROOT, encoding: "utf8", timeout: 600_000 });
    const out = JSON.parse(r.stdout) as { schema: string; exitCode: number; plants: { plant: string; caught: boolean | null; observed: string; expected: string }[] };
    expect(out.schema).toBe("rewa.selftest/1");
    expect(r.status).toBe(out.exitCode);
    const byName = Object.fromEntries(out.plants.map((p) => [p.plant, p]));
    for (const name of ["app-copy-not-move", "app-correct-move", "app-receipt-tampered"]) expect(byName[name], name).toMatchObject({ caught: true });
    expect(byName["app-copy-not-move"].observed).toBe("failed");
    expect(byName["app-correct-move"].observed).toBe("passed");
    expect(byName["app-receipt-tampered"].observed).toBe("invalid");
    for (const p of out.plants) expect(p.caught === true || (p.caught === null && p.observed.startsWith("skipped: ")), JSON.stringify(p)).toBe(true);
    expect(out.exitCode).toBe(out.plants.some((p) => p.caught === null) ? 3 : 0);
  }, 600_000);
});
