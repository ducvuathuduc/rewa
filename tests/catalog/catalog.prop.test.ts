import { hostname, userInfo } from "node:os";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AGENT_TARGETS, DEFAULT_TEMPLATES_DIR, NAME_PATTERN, generateCatalog, type Catalog, type RenderTarget } from "../../src/catalog/generator.js";
import type { AdapterPair } from "../../src/adapters/types.js";
import { catalogPairs } from "../../src/catalog/targets.js";
import { GATE_SKILLS, ROLES } from "../../src/catalog/task-kinds.js";

// Feature: polyglot-parity-toolkit, 13 - Catalog determinism, counts and naming
// For every non-empty subset of the gate Skills and of the registered Language_Pairs, the
// Catalog_Generator renders exactly one Skill per gate Skill, one page per target language under the
// main Skill (when it is in the subset) and one Subagent per role. Every name is 1-64 characters of a-z, 0-9
// and - and unique within its kind, and two runs on the same inputs produce the same file list with
// byte-identical LF-terminated contents holding no timestamp, absolute path, user or machine name.
// **Validates: Requirements 17.1, 17.2, 17.3, 17.4**

afterEach(() => {
  vi.useRealTimers();
});

const pairListArb: fc.Arbitrary<AdapterPair[]> = fc.subarray(catalogPairs(), { minLength: 1 });
const skillSetArb = fc.oneof(fc.constant([...GATE_SKILLS]), fc.shuffledSubarray([...GATE_SKILLS], { minLength: 1 }));
const targetArb = fc.constantFrom<RenderTarget>(...AGENT_TARGETS, "skills", "setup");

const ISO_TIMESTAMP = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z/g;

function forbiddenValues(): string[] {
  const values = [DEFAULT_TEMPLATES_DIR, process.cwd(), hostname()];
  try {
    values.push(userInfo().username);
  } catch {
    // no user name available
  }
  return values.filter((v) => v.length >= 3).map((v) => v.toLowerCase());
}

function files(catalog: Catalog): Array<[string, Buffer]> {
  return [...catalog.skills, ...catalog.references, ...catalog.agents].map((e) => [e.path, Buffer.from(e.content, "utf8")]);
}

describe("Property 13: Catalog determinism, counts and naming", () => {
  it("renders one Skill per gate Skill, one page per target and one Subagent per role, byte-identical across runs", () => {
    const forbidden = forbiddenValues();
    vi.useFakeTimers({ toFake: ["Date"] });
    fc.assert(
      fc.property(
        pairListArb,
        skillSetArb,
        targetArb,
        fc.date({ min: new Date("2000-01-01T00:00:00Z"), max: new Date("2099-12-31T00:00:00Z"), noInvalidDate: true }),
        fc.date({ min: new Date("2000-01-01T00:00:00Z"), max: new Date("2099-12-31T00:00:00Z"), noInvalidDate: true }),
        (pairs, skills, agent, t1, t2) => {
          vi.setSystemTime(t1);
          const one = generateCatalog({ pairs, skills, agent });
          vi.setSystemTime(t2);
          const two = generateCatalog({ pairs, skills, agent });

          expect(one.skills.map((s) => s.name)).toEqual(skills.map((s) => `rewa-${s.slug}`));
          const targets = [...new Set(pairs.map((p) => p.targetLang))];
          expect(one.references.map((r) => r.page)).toEqual(skills.flatMap((s) => [...(s.slug === "port" ? targets : []), ...s.references]));
          expect(one.agents.map((a) => a.name)).toEqual(ROLES.map((r) => `rewa-${r.slug}`));

          for (const list of [one.skills, one.agents]) {
            const names = list.map((e) => e.name);
            expect(new Set(names).size).toBe(names.length);
            for (const n of names) expect(n).toMatch(NAME_PATTERN);
          }

          const a = files(one);
          const b = files(two);
          expect(b.map(([p]) => p)).toEqual(a.map(([p]) => p));
          expect(new Set(a.map(([p]) => p)).size).toBe(a.length);
          for (let i = 0; i < a.length; i++) {
            const [path, bytes] = a[i]!;
            expect(bytes.equals(b[i]![1]), path).toBe(true);
            const text = bytes.toString("utf8");
            expect(text.includes("\r"), path).toBe(false);
            expect(text.endsWith("\n") && !text.endsWith("\n\n"), path).toBe(true);
            expect(text.match(ISO_TIMESTAMP) ?? [], path).toEqual([]);
            expect(text.includes(t1.toISOString()) || text.includes(t2.toISOString()), path).toBe(false);
            expect(/(?<![A-Za-z])[A-Za-z]:[\\/]|\/(?:Users|home)\/[^\s/]+/.test(text), `${path} holds an absolute path`).toBe(false);
            const lower = text.toLowerCase();
            for (const v of forbidden) expect(lower.includes(v), `${path} holds ${v}`).toBe(false);
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});
