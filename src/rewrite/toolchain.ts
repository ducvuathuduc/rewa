// Which installed compiler builds here. The default one of Rust on Windows may
// have no linker while another installed one brings its own. Every build of a
// port, in a rewrite and in `rewa app`, `rewa http` and `rewa measure`, uses
// the same choice. When none builds, that is no mistake of the port.

import { homedir } from "node:os";
import { basename } from "node:path";
import { rustToolchain } from "../adapters/lang/rust.js";
import type { ToolchainReq } from "../adapters/types.js";
import { type DoctorTask, doctorReport, doctorText } from "../setup/doctor.js";
import { languageName } from "../toolkit-cli/languages.js";
import { CliStop } from "../toolkit-cli/shared.js";
import { paint } from "../ui.js";

/** The question to `rewa doctor` that says what the compiler of Rust lacks here. */
export const RUST_DOCTOR: DoctorTask = "review-rust";

/** Chooses a compiler of `language` that builds here for every build after this one, or stops with what `doctor` says. `again`: what to run then. */
export async function chooseCompiler(compiler: ToolchainReq, language: string, doctor: DoctorTask | undefined, again: string): Promise<void> {
  const problem = await compiler.probe?.();
  if (problem === undefined) return;
  const report = doctor === undefined ? undefined : await doctorReport({ task: doctor, home: homedir(), env: process.env, platform: process.platform });
  const lacking = report?.checks.filter((c) => !c.ok) ?? [];
  const said = lacking.length === 0 ? `${problem}. ${compiler.installHint}` : doctorText({ ...report!, checks: lacking }, paint).trimEnd();
  throw new CliStop(3, `nothing was built, because this computer cannot build ${languageName(language)} programs now. The port is not the reason:\n${said.replace(/^/gm, "    ")}\nThen run ${again} again.`);
}

/** The same before a build command that a configuration names, such as `cargo build --release`. */
export async function chooseCompilerFor(build: readonly string[]): Promise<void> {
  if (/^(?:cargo|rustc)(?:\.exe)?$/i.test(basename(build[0]!))) await chooseCompiler(rustToolchain(), "rust", RUST_DOCTOR, "the same command");
}
