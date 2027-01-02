// `rewa rewrite patch`: writes the files of the port as one unified diff and a
// description for a person to read. REWA runs no git command and never commits
// or pushes; the person applies the patch.

import { isUtf8 } from "node:buffer";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join, posix } from "node:path";
import { unifiedDiff } from "../patch.js";
import type { CommandContext } from "../toolkit-cli/command.js";
import { languageName } from "../toolkit-cli/languages.js";
import { type Answer, count, here, paragraphs } from "./answer.js";
import { portFiles } from "./port.js";
import { HOME, type Rewrite, locked, readJson, replaceFile } from "./state.js";

export const PATCH_FILE = "port.patch";
export const BODY_FILE = "port.pr.md";
export const CLOSING = "A person applies this patch; REWA does not commit, push or open pull requests.";

export interface PatchBuilt {
  /** Every file of the port. */
  files: string[];
  /** Files with bytes that are not text, listed in the description instead of the patch. */
  binary: string[];
  patch: string;
}

/** Whether a file is binary: a zero byte, or bytes that are not UTF-8 text. */
const isBinary = (bytes: Buffer): boolean => bytes.includes(0) || !isUtf8(bytes);

/** The patch of every text file of the port, each as a new file, sorted by path. */
export function buildPatch(r: Rewrite): PatchBuilt {
  const files = portFiles(r);
  const binary: string[] = [];
  const parts: string[] = [];
  for (const f of files) {
    const bytes = readFileSync(join(r.port, f));
    if (isBinary(bytes)) {
      binary.push(f);
      continue;
    }
    parts.push(unifiedDiff(posix.join(r.plan.out.replaceAll("\\", "/"), f), null, bytes.toString("utf8")));
  }
  return { files, binary, patch: parts.join("") };
}

/** The last result of `rewrite check --all`, when it has one. */
export function lastVerdict(r: Rewrite): string | undefined {
  const path = join(r.dir, "report.json");
  if (!existsSync(path)) return undefined;
  try {
    const report = readJson<{ decision?: unknown }>(path);
    return typeof report.decision === "string" ? report.decision : undefined;
  } catch {
    return undefined;
  }
}

export function patchBody(r: Rewrite, built: PatchBuilt, verdict: string | undefined): string {
  const to = languageName(r.plan.to);
  const binary =
    built.binary.length === 0
      ? "Binary files: none."
      : ["Binary files, not in the patch:", ...built.binary.map((f) => `- ${f} (${statSync(join(r.port, f)).size} bytes)`)].join("\n");
  return [
    `# Rewrite to ${to}: port patch`,
    "",
    `Target language: ${to} (${r.plan.to})`,
    `Files: ${built.files.length} (${built.files.length - built.binary.length} in the patch, ${built.binary.length} binary)`,
    `Last whole-port verdict: ${verdict ?? "none yet"}`,
    "",
    binary,
    "",
    "Apply the patch from the project folder:",
    "",
    "```bash",
    `git apply .rewa/rewrite/${PATCH_FILE}`,
    "```",
    "",
    CLOSING,
    "",
  ].join("\n");
}

export async function patch(ctx: CommandContext, r: Rewrite): Promise<Answer> {
  const result = await locked(r.dir, () => {
    const built = buildPatch(r);
    const verdict = lastVerdict(r);
    replaceFile(join(r.dir, PATCH_FILE), built.patch);
    replaceFile(join(r.dir, BODY_FILE), patchBody(r, built, verdict));
    return { built, verdict };
  });
  const { built, verdict } = result;
  const patchPath = `${HOME}/${PATCH_FILE}`;
  const bodyPath = `${HOME}/${BODY_FILE}`;
  const to = languageName(r.plan.to);
  return {
    exitCode: 0,
    text: paragraphs(
      [
        `Wrote ${here(ctx, r, patchPath)} and ${here(ctx, r, bodyPath)}: ${count(built.files.length, "file")} of the port in ${to}${built.binary.length === 0 ? "" : `, ${count(built.binary.length, "binary file")} listed in the description`}.`,
        `Last whole-port verdict: ${verdict ?? "none yet"}.`,
      ],
      [`A person applies the patch from the project folder: git apply ${patchPath}`, CLOSING],
    ),
    json: { schema: "rewa.rewrite-patch/1", to: r.plan.to, files: built.files, binary: built.binary, verdict: verdict ?? null, patch: patchPath, body: bodyPath, closing: CLOSING },
  };
}
