// How the finished program is compared with the original: each command, service
// and set of pages by a file that says how both sides are started.

import { existsSync, readdirSync } from "node:fs";
import { join, posix } from "node:path";
import { EXAMPLE_CONFIG } from "../rewa/app/config.js";
import { EXAMPLE_HTTP_CONFIG, EXAMPLE_REQUEST } from "../rewa/http/config.js";
import type { CommandContext } from "../toolkit-cli/command.js";
import { slug } from "./plan.js";
import type { Part } from "./scan.js";
import type { Rewrite } from "./state.js";
import { TARGETS } from "./targets.js";

/** The check for each kind of part, and what its file is called. A desktop or mobile app has none yet. */
export const CHECKS = { command: "app", service: "http", web: "web" } as const;
export type CheckKind = (typeof CHECKS)[keyof typeof CHECKS];

/** What stands in the file of a check, and in the one beside it. */
const EXAMPLES: Readonly<Record<CheckKind, string>> = {
  app: EXAMPLE_CONFIG,
  http: `${EXAMPLE_HTTP_CONFIG}, with one request per line in requests.jsonl: ${EXAMPLE_REQUEST}`,
  web: '{"schema":"rewa.web/1","source":{"serve":{"name":"original","run":["npm","start"],"ready":"http://localhost:3000/"}},"candidate":{"serve":{"name":"port","run":["npm","start","--prefix","port"],"ready":"http://localhost:3001/"}},"flows":"flows.json"}, with the flows in flows.json: {"schema":"rewa.web-flows/1","flows":[{"name":"start","steps":[{"goto":"/"},{"snapshot":"start"}]}]}',
};
/** The file of the port in which the program of a part begins. */
function programOf(plan: Rewrite["plan"], part: Part | undefined): string | undefined {
  const within = (dir: string, path: string): boolean => dir === "" || path.startsWith(`${dir}/`);
  const { programs = [], parts } = plan;
  const files = plan.packages.flatMap((p) => p.files).map((f) => ({ path: f.path, to: posix.relative(plan.out, f.to) })).filter((f) => programs.includes(f.to));
  // A part in a folder below has programs of its own.
  const own = part === undefined ? [] : files.filter((f) => within(part.dir, f.path) && !parts.some((q) => q.dir.length > part.dir.length && within(part.dir, `${q.dir}/`) && within(q.dir, f.path)));
  const called = own.find((f) => f.to.split(/[/.]/).some((word) => slug(word) === slug(part!.name)));
  return (called ?? own[0])?.to ?? programs[0];
}

/** The words that start the port of a part in the file of its check. */
export function startOf(r: Pick<Rewrite, "plan">, check: { part: Part } | undefined): string | undefined {
  const main = programOf(r.plan, check?.part);
  const port = main === undefined ? undefined : TARGETS[r.plan.to]!.starts?.({ out: r.plan.out, name: r.plan.name, main });
  return port === undefined ? undefined : JSON.stringify(port).slice(1, -1);
}

/** How to make a missing file and use it. */
export function howToWrite(ctx: CommandContext, r: Pick<Rewrite, "root" | "plan">, kind: CheckKind, file: string): string[] {
  const port = startOf(r, partChecks(r).find((c) => c.kind === kind && c.file === file));
  return [
    `${file}, for example: ${EXAMPLES[kind]}`,
    `"source" is the original, "candidate" the port${port === undefined ? "." : `: ${port}.`}`,
    ...(kind === "app" ? ['"fresh" names folders that the program reads or changes: each run gets a copy. "normalize":["crlf"] makes both kinds of line ends equal.'] : []),
    `Record the original with it: ${ctx.product.cliName} ${kind} record --config ${file}`,
  ];
}

export interface PartCheck {
  part: Part;
  kind?: CheckKind;
  /** Its file, relative to the project: the one that is there, or the one to create. */
  file?: string;
  exists: boolean;
}

/** Every `rewa.app.json`, `rewa.http.json` and `rewa.web.json` of the project and of the port, with names such as `rewa.app.admin.json`. */
export function checkFiles(r: Pick<Rewrite, "root" | "plan">): { kind: CheckKind; file: string }[] {
  const folders = [...new Set(["", r.plan.out, ...r.plan.parts.map((p) => p.dir)])].filter((d) => existsSync(join(r.root, d)));
  return folders.flatMap((d) => readdirSync(join(r.root, d)).sort().flatMap((f) => {
    const kind = /^rewa\.(app|http|web)(?:\.[\w-]+)?\.json$/.exec(f)?.[1] as CheckKind | undefined;
    return kind === undefined ? [] : [{ kind, file: posix.join(d, f) }];
  }));
}

/** What the project ships besides functions, each with the file that compares it. */
export function partChecks(r: Pick<Rewrite, "root" | "plan">): PartCheck[] {
  const files = checkFiles(r);
  const parts = r.plan.parts.filter((p) => p.kind !== "library");
  return parts.map((part): PartCheck => {
    const kind = CHECKS[part.kind as keyof typeof CHECKS] as CheckKind | undefined;
    if (kind === undefined) return { part, exists: false };
    const only = parts.filter((p) => p.kind === part.kind).length === 1;
    const own = files.filter((f) => f.kind === kind);
    const named = `rewa.${kind}.${slug(part.name)}.json`;
    const found = own.find((f) => posix.basename(f.file) === named) ?? own.find((f) => part.dir !== "" && posix.dirname(f.file) === part.dir) ?? (only ? own[0] : undefined);
    return { part, kind, file: found?.file ?? (only ? `rewa.${kind}.json` : named), exists: found !== undefined };
  });
}
