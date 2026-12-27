// How the finished program of each part is compared: with its own file and its own way to start.

import { describe, expect, it } from "vitest";
import { howToWrite, partChecks } from "../../src/rewrite/parts.js";
import type { Part } from "../../src/rewrite/scan.js";
import type { Rewrite } from "../../src/rewrite/state.js";
import { context } from "./run.js";

const part = (kind: Part["kind"], name: string, dir: string): Part => ({ kind, name, dir, why: "" });

describe("the check of a finished program", () => {
  const plan = {
    to: "rust", out: "rust", name: "shop",
    parts: [part("service", "gateway", "gateway"), part("service", "pricing", "pricing"), part("command", "stock", "stock"), part("command", "refill", "stock")],
    programs: ["src/bin/gateway.rs", "src/bin/app.rs", "src/bin/stock.rs", "src/bin/refill.rs"],
    packages: [{ files: [{ path: "gateway/src/server.ts", to: "rust/src/bin/gateway.rs" }, { path: "pricing/app.py", to: "rust/src/bin/app.rs" }] }, { files: [{ path: "stock/cmd/stock/main.go", to: "rust/src/bin/stock.rs" }, { path: "stock/cmd/refill/main.go", to: "rust/src/bin/refill.rs" }] }],
  } as unknown as Rewrite["plan"];
  const r = { root: import.meta.dirname, plan } as Rewrite;

  it("starts the program of its own part, not the first one of the project", () => {
    const started = partChecks(r).map((c) => [c.file, /release\/(\w+)/.exec(howToWrite(context("."), r, c.kind!, c.file!).join("\n"))?.[1]]);
    expect(started).toEqual([["rewa.http.gateway.json", "gateway"], ["rewa.http.pricing.json", "app"], ["rewa.app.stock.json", "stock"], ["rewa.app.refill.json", "refill"]]);
  });
});
