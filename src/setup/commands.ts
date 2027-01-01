import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { snapshot } from "../port-project/analyze.js";
import { join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { paint, type Style } from "../ui.js";
import type { CommandContext, CommandSpec } from "../toolkit-cli/command.js";
import { fromHere } from "../toolkit-cli/gate-summary.js";
import { CliStop } from "../toolkit-cli/shared.js";
import { agents } from "./catalog.js";
import { changesOf, type GoProject, targetsFor } from "./files.js";
import { setup, type SetupContext } from "./installer.js";
import { installCommand, onPath, withLocalPaths } from "./launch.js";
import { HOOK_CONFIG, hookTargets, packageSpec, parseHookMode, projectManifest, supportsHooks, type HookMode } from "./hooks.js";
import { homeOf, projectKey, trustProject, untrustProject } from "./trust.js";
import { chooseAgents, firstTask, terminalPrompt, type SetupPrompt } from "./guided.js";
import { DOCTOR_MISSING, DOCTOR_TASKS, doctorReport, doctorSummary, doctorText, probePython, readDoctorState, type DoctorTask } from "./doctor.js";

function context(ctx: CommandContext): SetupContext {
  return { home: homeOf(ctx.env), env: ctx.env, cwd: ctx.cwd, platform: process.platform };
}

/** `.rewa/hook.json`, written the same way on every system. */
const hookName = HOOK_CONFIG.split(sep).join("/");

async function guidedSetup(ctx: CommandContext): Promise<number> {
  const prompt = (ctx.services.setupPrompt as SetupPrompt | undefined) ?? terminalPrompt();
  if (!prompt) {
    throw new CliStop(2, "nothing was set up, because this is not a terminal. Name the agent: rewa setup --agent codex\n  Agents: " + agents.filter(a => a.available !== false).map(a => a.id).join(", "));
  }
  try {
    const setupCtx = context(ctx);
    const selected = await chooseAgents(agents, setupCtx, ctx.io.err, prompt);
    if (!selected) {
      ctx.io.err("Setup cancelled.\n");
      return 0;
    }
    let go: GoProject | undefined;
    if (selected.some(agent => agent.id === "claude-code") && existsSync(join(setupCtx.cwd,"package.json"))) {
      ctx.io.err("\nREWA can check a Go version of this TypeScript package without asking each time. A check runs this package and the generated Go code on your computer, so say yes only for a project you trust.\n");
      const answer = await prompt.question("Allow these checks for " + setupCtx.cwd + "? [y/N] ");
      if (answer === undefined) return 0;
      if (/^(y|yes)$/i.test(answer.trim())) go = { root: realpathSync(setupCtx.cwd), digest: snapshot(setupCtx.cwd).digest };
    }
    const targets = selected.flatMap(agent => targetsFor(agent, setupCtx, agent.id === "claude-code" ? go : undefined));
    const options = { context: setupCtx, uninstall: false, agent: "all", targets };
    const preview = setup({ ...options, dryRun: true });
    if (preview.failed) {
      for (const line of preview.lines.filter(line => line.startsWith("!"))) ctx.io.err(line + "\n");
      ctx.io.err("Setup could not prepare all selected agents. No changes were made.\n");
      return 1;
    }
    const changes = new Set(preview.lines.filter(line => line.startsWith("+++ ")).map(line => line.slice(4)));
    const names = new Intl.ListFormat("en").format(selected.map(agent => agent.name));
    if (changes.size) {
      ctx.io.err("\nREWA will add:\n");
      for (const line of changesOf(targets, changes)) ctx.io.err("  " + line + "\n");
      if (selected.some(agent => agent.id === "claude-desktop")) ctx.io.err("Quit Claude Desktop before applying the changes.\n");
      const answer = await prompt.question("Apply these changes? [y/N] ");
      if (!answer || !/^(y|yes)$/i.test(answer.trim())) {
        ctx.io.err("Setup cancelled.\n");
        return 0;
      }
      const applied = setup({ ...options, dryRun: false });
      if (applied.failed) {
        for (const line of applied.lines.filter(line => line.startsWith("!"))) ctx.io.err(line + "\n");
        return 1;
      }
      ctx.io.out("Restart " + names + " to load REWA.\n");
    } else {
      ctx.io.out("Open " + names + ". REWA is already set up.\n");
    }
    if (selected.some(agent => agent.id === "aider")) ctx.io.out("Start Aider with aider --read AGENTS.md.\n");
    if (!onPath("rewa", setupCtx)) {
      const spec = packageSpec();
      const answer = await prompt.question("Install the rewa command too, so that you and your agent can type rewa? It runs npm install -g " + spec + " [Y/n] ");
      if (answer !== undefined && /^(|y|yes)$/i.test(answer.trim())) {
        ctx.io.out(installCommand(spec, setupCtx) ? "The rewa command is ready.\n" : "npm could not install it. Try it yourself later: npm install -g rewa-agents\n");
      }
    }
    ctx.io.out("\nIn the folder of your project, tell your agent:\n  " + firstTask + "\n");
    return 0;
  } finally {
    prompt.close();
  }
}

/** `rewa setup --list`: what is detected, managed and allowed here, without changing anything. */
async function listSetup(ctx: CommandContext, json: boolean): Promise<number> {
  const setupCtx = context(ctx);
  const state = readDoctorState(setupCtx.home, setupCtx.cwd);
  const detected = agents.filter((agent) => agent.available !== false).flatMap((agent) => {
    try {
      const there = (agent.scope === "user" && existsSync(agent.file(setupCtx))) || (agent.detection !== undefined && onPath(agent.detection, setupCtx));
      return there ? [{ id: agent.id, name: agent.name }] : [];
    } catch {
      return [];
    }
  });
  const files = state.setup.files;
  const trustedProjects = state.trustedHooks.projects;
  const python = await probePython(setupCtx.env);
  const runtime = { node: process.version, python: python ?? null };
  if (json) {
    ctx.io.out(JSON.stringify({ agents: detected, files, trustedProjects, runtime }, null, 2) + "\n");
    return 0;
  }
  const problems = [...state.setup.problems, ...state.trustedHooks.problems];
  if (files.length === 0 && trustedProjects.length === 0 && problems.length === 0) {
    ctx.io.out("Nothing is set up on this computer. Run rewa setup to connect an agent.\n");
    return 0;
  }
  const lines: string[] = ["Detected agents:"];
  if (detected.length === 0) lines.push("  none");
  for (const agent of detected) lines.push(`  ${agent.name} (${agent.id})`);
  lines.push("", "Managed files:");
  if (files.length === 0) lines.push("  none");
  for (const file of files) {
    const line = `  ${file.state.padEnd(7)}  ${file.kind.padEnd(6)}  ${file.path}  (${file.agent})`;
    lines.push(file.problem === undefined ? line : `${line}  ${file.problem}`);
  }
  lines.push("", "Allowed hook projects:");
  if (trustedProjects.length === 0) lines.push("  none");
  for (const project of trustedProjects) lines.push(`  ${project.state.padEnd(7)}  ${project.path}`);
  lines.push("", "Runtime:", `  Node ${runtime.node}`, `  ${runtime.python ?? "Python not found"}`);
  for (const problem of problems) lines.push("", `! ${problem.path}: ${problem.problem}`);
  ctx.io.out(lines.join("\n") + "\n");
  return 0;
}

export const setupCommand: CommandSpec = {
  name: "setup",
  summary: "connect your coding agent with REWA, or disconnect it",
  usesLlm: false,
  flags: [
    { name: "agent", kind: "string", value: "<id|all>", description: "Adapter ID. Use all with --dry-run or --uninstall." },
    { name: "dry-run", kind: "boolean", description: "Print the proposed changes without writing any files." },
    { name: "hooks", kind: "boolean", description: "Opt in to project hooks. Use with --hook-suite, or with --hook-manifest and --hook-sha256, or alone to allow the .rewa/hook.json a project already has." },
    { name: "hook-suite", kind: "string", value: "<date|escape>", description: "Opt in to project hooks for a trusted Go port in port/." },
    { name: "hook-manifest", kind: "string", value: "<file>", description: "Owner-pinned rewa.project/1 manifest inside the project for the hooks to check." },
    { name: "hook-sha256", kind: "string", value: "<digest>", description: "Owner SHA-256 of the --hook-manifest bytes." },
    { name: "uninstall", kind: "boolean", description: "Remove only files and entries managed by REWA setup." },
    { name: "list", kind: "boolean", description: "Print detected agents, managed files, allowed hook projects and runtime versions. Changes nothing." },
    { name: "json", kind: "boolean", description: "With --list, print one JSON object {agents, files, trustedProjects, runtime}." },
  ],
  examples: ["setup", "setup --agent all --dry-run", "setup --agent codex --hooks --hook-suite escape", "setup --agent claude-code --hooks --hook-manifest project.json --hook-sha256 <digest>", "setup --agent claude-code --hooks", "setup --uninstall", "setup --list", "setup --list --json"],
  async run(flags, ctx) {
    if (flags.list === true) {
      if (Object.keys(flags).some((name) => name !== "list" && name !== "json")) {
        throw new CliStop(2, "--list cannot be combined with --agent, --dry-run, --hooks or --uninstall.", true);
      }
      return listSetup(ctx, flags.json === true);
    }
    if (flags.json === true) throw new CliStop(2, "Use --json with --list.", true);
    if (Object.keys(flags).length === 0) return guidedSetup(ctx);
    const dryRun = flags["dry-run"] === true;
    const uninstall = flags.uninstall === true;
    const id = flags.agent === undefined && uninstall ? "all" : flags.agent;
    if (typeof id !== "string" || (id !== "all" && !agents.some(a => a.id === id))) {
      throw new CliStop(2, "Choose --agent from " + agents.map(a => a.id).join(", ") + ", or all.", true);
    }
    if (id === "all" && !dryRun && !uninstall) {
      throw new CliStop(2, "Choose the agent to install. Use --agent all --dry-run to preview every adapter.", true);
    }
    const candidates = uninstall ? [] : agents.filter(agent => id === "all" || id === agent.id);
    const supported = candidates.filter(agent => agent.available !== false);
    if (id !== "all" && candidates.length && !supported.length) throw new CliStop(2, "This adapter is unavailable.", true);
    const setupCtx = context(ctx);
    const hookSuite = flags["hook-suite"];
    const hookManifest = flags["hook-manifest"];
    const hookSha = flags["hook-sha256"];
    const wantsHooks = flags.hooks === true || hookSuite !== undefined || hookManifest !== undefined || hookSha !== undefined;
    const hookFile = join(setupCtx.cwd, HOOK_CONFIG);
    const existingHook = existsSync(hookFile) ? readFileSync(hookFile) : undefined;
    const ownMode = hookSuite !== undefined || hookManifest !== undefined || hookSha !== undefined;
    let hookMode: HookMode | undefined;
    /** `--hooks` without a mode allows the `.rewa/hook.json` that the project already has. */
    let adopt = false;
    if (wantsHooks) {
      if (uninstall || !supportsHooks(id)) throw new CliStop(2, "Choose a supported hook client: claude-code, codex, cursor, gemini-cli or kiro.", true);
      if (hookManifest !== undefined || hookSha !== undefined) {
        if (hookSuite !== undefined || typeof hookManifest !== "string" || typeof hookSha !== "string") {
          throw new CliStop(2, "Pass --hook-manifest <file> together with --hook-sha256 <digest>, without --hook-suite.", true);
        }
        hookMode = projectManifest(context(ctx), hookManifest, hookSha);
      } else if (hookSuite === "date" || hookSuite === "escape") {
        hookMode = { suite: hookSuite };
      } else if (existingHook !== undefined) {
        hookMode = parseHookMode(existingHook);
        adopt = true;
      } else {
        throw new CliStop(2, "Choose --hook-suite date or escape, or --hook-manifest <file> with --hook-sha256 <digest>.", true);
      }
    }
    if (adopt && hookMode && "manifest" in hookMode && !dryRun) {
      ctx.io.err(`The ${hookName} of this project asks REWA to check it with its manifest ${hookMode.manifest} (sha256 ${hookMode.sha256}). Such a check builds and runs the code of this project on your computer.\n`);
      const prompt = (ctx.services.setupPrompt as SetupPrompt | undefined) ?? terminalPrompt();
      if (!prompt) {
        throw new CliStop(2, "This is not a terminal, so REWA cannot ask. Run the command in a terminal to answer, or pass --hook-manifest <file> --hook-sha256 <digest> to allow it without a question.", true);
      }
      try {
        const answer = await prompt.question("Allow it? [y/N] ");
        if (!answer || !/^(y|yes)$/i.test(answer.trim())) {
          ctx.io.out("Setup cancelled. Nothing was changed.\n");
          return 0;
        }
      } finally {
        prompt.close();
      }
    }
    const targets = supported.flatMap(agent => targetsFor(agent, setupCtx));
    if (hookMode && supportsHooks(id)) {
      const hooks = hookTargets(setupCtx, id, hookMode).map(target => ({ ...target, projectRoot: setupCtx.cwd }));
      targets.push(...(adopt ? hooks.filter(target => target.file !== hookFile) : hooks));
    }
    const result = setup({ context: setupCtx, dryRun, uninstall, agent: id, targets });
    for (const line of result.lines) ctx.io.out(line + "\n");
    for (const agent of candidates.filter(agent => agent.available === false)) ctx.io.out("  " + agent.id + " unavailable\n");
    if (!result.lines.length && uninstall) ctx.io.out("No managed entries to remove.\n");
    if (hookMode && !dryRun && !uninstall && !result.failed) {
      trustProject(setupCtx.home, projectKey(setupCtx.cwd), readFileSync(join(setupCtx.cwd, HOOK_CONFIG)));
      ctx.io.out("The hooks may run REWA in this project.\n");
      if (adopt) {
        const runs = "suite" in hookMode ? `suite ${hookMode.suite}. A check builds and runs the Go code in port/ of this project.` : `manifest ${hookMode.manifest} (sha256 ${hookMode.sha256}). A check builds and runs the code of this project.`;
        ctx.io.out(`Allowed ${hookName} of this project as it is: ${runs}\n`);
      }
    } else if (uninstall) {
      untrustProject(setupCtx.home, projectKey(setupCtx.cwd));
    } else if (ownMode && result.lines.some(line => line.startsWith("!") && line.includes(hookFile))) {
      ctx.io.out("REWA did not write .rewa/hook.json and left it as it is. To allow it as it is, run `rewa setup --hooks` without a mode.\n");
    }
    if (!result.failed && !dryRun && !uninstall) {
      ctx.io.out("\nRestart " + supported.map(agent => agent.name).join(", ") + ". Then tell it in the folder of your project:\n  " + firstTask + "\n");
      if (!onPath("rewa", setupCtx)) ctx.io.out("For the rewa command in your terminal: npm install -g rewa-agents\n");
    }
    return result.failed ? 1 : 0;
  },
};

function version(command: string, args: string[], ctx: SetupContext, env = ctx.env): string | undefined {
  const r = spawnSync(command, args, { cwd: ctx.home, env, encoding: "utf8", timeout: 5000, windowsHide: true });
  return r.status === 0 ? r.stdout.trim() || undefined : undefined;
}

export const doctorCommand: CommandSpec = {
  name: "doctor",
  summary: "list the compilers and runtimes here, the languages they make ready and how to fix each problem",
  usesLlm: false,
  flags: [
    { name: "task", kind: "string", value: "<" + DOCTOR_TASKS.join("|") + ">", description: "Check only what this task needs. Exit 0 ready, 3 a toolchain is missing. Default: every language pair." },
    { name: "json", kind: "boolean", description: "Print one JSON document {ok, checks:[{name, ok, version?, path?, problem?, fix?}], ready?, setup, trustedHooks, configs}." },
    { name: "summary", kind: "boolean", description: "Print one line per tool, then the languages that are ready. With --json, print the same JSON document." },
    { name: "ascii", kind: "boolean", description: "Use ASCII signs only, for a log file or a simple terminal." },
    { name: "no-color", kind: "boolean", description: "Print no ANSI colour codes. NO_COLOR works too." },
  ],
  examples: ["doctor", "doctor --task review-go --json", "doctor --summary", "doctor --ascii --no-color"],
  async run(flags, ctx) {
    const setupCtx = context(ctx);
    const task = flags.task;
    if (task !== undefined && !(DOCTOR_TASKS as readonly unknown[]).includes(task)) {
      throw new CliStop(2, "Choose --task from " + DOCTOR_TASKS.join(", ") + ".", true);
    }
    const report = await doctorReport({
      task: task as DoctorTask | undefined, home: setupCtx.home, env: setupCtx.env, platform: setupCtx.platform,
      cwd: ctx.cwd, state: true,
    });
    if (flags.json === true) {
      ctx.io.out(JSON.stringify(report, null, 2) + "\n");
    } else {
      const draw = flags["no-color"] === true ? (_style: Style, text: string) => text : paint;
      const options = { ascii: flags.ascii === true };
      ctx.io.out(flags.summary === true ? doctorSummary(report, draw, options) : doctorText(report, draw, options));
    }
    return report.ok ? 0 : DOCTOR_MISSING;
  },
};

/** A call, or the calls in order, whose last answer differs. */
interface Witness {
  op?: string;
  value?: unknown;
  calls?: { op: string; value: unknown }[];
  expected: unknown[];
  actual: unknown[];
}

interface ReviewResult {
  decision: string;
  reason?: string;
  verified?: boolean;
  receipt?: string;
  witness?: Witness;
  sequence?: Witness;
  regression?: string;
}

/** `escape("'")   original "&#39;"   port "&#x27;"` */
function witnessText(w: Witness): string {
  const calls = (w.calls ?? [{ op: w.op, value: w.value }]).map(c => c.op + "(" + JSON.stringify(c.value) + ")");
  return calls.join(", then ") + "   original " + JSON.stringify(w.expected[0]) + "   port " + JSON.stringify(w.actual[0]);
}

export const demoCommand: CommandSpec = {
  name: "demo",
  summary: "see REWA catch a mistake in a port, then accept the corrected one",
  usesLlm: false,
  flags: [{ name: "runs-dir", kind: "path", value: "<directory>", description: "Output for receipts. Default: runs/ in the current directory." }],
  examples: ["demo"],
  async run(flags, ctx) {
    const setupCtx = context(ctx);
    const env = withLocalPaths(setupCtx);
    if (!version("go", ["version"], setupCtx, env)) {
      ctx.io.err("Go is needed for the bundled native review. Run rewa doctor for installation guidance.\n");
      return 3;
    }
    const cli = fileURLToPath(new URL("../rewa-cli.js", import.meta.url));
    const runs = resolve(ctx.cwd, typeof flags["runs-dir"] === "string" ? flags["runs-dir"] : "runs");
    const { out } = ctx.io;
    /** Prints a step before it runs: the review blocks this process, so the line must be out first. */
    const step = async (n: number, text: string): Promise<void> => {
      out(paint("bold", n + "/3") + "  " + text + " ...\n");
      await new Promise(done => setImmediate(done));
    };
    const good = (text: string): void => out("     " + paint("good", "✓") + " " + text + "\n");
    function review(example: string, verify?: string): ReviewResult {
      const argv = [cli, "review", "--suite", "escape", "--example", example, "--runs-dir", runs, "--json"];
      if (verify) argv.push("--verify", verify);
      const result = spawnSync(process.execPath, argv, { cwd: ctx.cwd, env, encoding: "utf8", timeout: 120000, windowsHide: true });
      if (result.error || !result.stdout) throw new Error(result.stderr || result.error?.message || "review produced no output");
      const observation = JSON.parse(result.stdout) as ReviewResult;
      if (result.status !== (observation.decision === "passed" ? 0 : observation.decision === "failed" ? 1 : 3)) {
        throw new Error(observation.reason ?? "unexpected review exit code");
      }
      return observation;
    }
    await step(1, "Checking a port with one planted mistake");
    const bad = review("bad");
    const witness = bad.witness ?? bad.sequence;
    if (bad.decision !== "failed" || !witness || !bad.regression) {
      ctx.io.err("The planted mistake was not caught. " + (bad.reason ?? "") + "\n");
      return 3;
    }
    out("     " + paint("bad", "✗") + " " + witnessText(witness) + "\n");
    out("     Native test that fails: " + paint("dim", fromHere(ctx.cwd, bad.regression)) + "\n");
    await step(2, "Checking the corrected port");
    const corrected = review("good");
    if (corrected.decision !== "passed" || !corrected.receipt) {
      ctx.io.err("The corrected port did not pass. " + (corrected.reason ?? "") + "\n");
      return 3;
    }
    good("every case matches");
    await step(3, "Replaying the receipt");
    const verified = review("good", corrected.receipt);
    if (verified.decision !== "passed" || !verified.verified) {
      ctx.io.err("The receipt did not replay. " + (verified.reason ?? "") + "\n");
      return 3;
    }
    good("same result: " + paint("dim", fromHere(ctx.cwd, corrected.receipt)));
    out("\nTry your own code: rewa gate --port-dir <port> --approve\n");
    return 0;
  },
};
