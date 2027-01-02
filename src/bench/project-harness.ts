/**
 * Benchmark core for project-level tasks.
 *
 * It uses the same harness core as the single-function benchmark: the same
 * alternating arm order, the same arm probe and inventory comparison, the same
 * prompt and snapshot digests, the same JSONL ledger and the same held-out
 * vault. A project run differs in what the task is: the snapshot is a whole
 * repository at a pinned commit minus its exclusion list, the prompt states the
 * port contract, the wall limit comes from the task, the score runs the task's
 * build and test commands and its hidden check set, and the agent's final
 * message and the project-level gate reports are saved with the run.
 */
import { spawnSync } from "node:child_process";
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, type Dirent } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, relative, resolve } from "node:path";
import { type DriverConfig, type ModelPrice, type OwnerApproval } from "./approval.js";
import { skillsAt, type ArmEntry } from "./arm-check.js";
import { probeStepArmInventory, toolkitLoadedEntries } from "./arm-probe.js";
import {
  defaultCodexCli, realCodexHome, resolveCodexCommand, runCodex, writeArmConfig,
  type Arm, type ArmHome, type CodexCli, type CodexCommand, type CodexRunResult, type RunCodexOptions,
} from "./codex-driver.js";
import { type BenchPaths, benchPaths, fileDigest, privateLocationProblems } from "./held-out.js";
import { HELDOUT_KEY_ENV, parseHeldOutKey, readEnvFileValue, withHeldOutTrace, type ProcessInfo, type ProcessLister } from "./held-out-vault.js";
import {
  HarnessProcesses, TOOLKIT_ENTRIES, TOOLKIT_MCP_NAME, TOOLKIT_PLUGIN_ID, lockLedger, probeArmInventory,
  publicCheckout, runBenchmark, treeDigest, writeMcpShim, type HarnessResult, type HarnessTask, type PreparedArm,
} from "./harness.js";
import { copyProjectSnapshot, projectPair, projectTaskPrompt, type ProjectTask } from "./project-task.js";
import {
  collectStepKeyValues, countRewaMcpCalls, realStepHome, resolveStepCommand, runStep, writeStepArmConfig,
  type StepArmHome, type StepCommand, type StepRunResult,
} from "./step-driver.js";
import { isLicenceFileName, licenceMatches } from "./task-set.js";
import { readRunRecords, saveRunRecord, type ProjectGateReport, type ProjectRunDetails, type RunArtifacts, type RunRecord } from "./run-record.js";
import { portPresent, type ScoreRecord } from "./scorer.js";
import { collectKeyValues } from "./transcript-redact.js";
import { benchToolchainEnv, withPathFirst } from "./toolchain-env.js";

/** Scorer version of project-level hidden checks and build/test commands. */
export const PROJECT_SCORER_VERSION = "rewa-project-scorer/1";
/** Wall-clock limit of one build or test command of the port. */
export const PROJECT_COMMAND_TIMEOUT_MS = 15 * 60 * 1000;

export interface ProjectHiddenCheckResult {
  /** Hidden checks whose answer matched the original. */
  passed: number;
  /** Hidden checks run; must equal the manifest's hiddenChecks.count. */
  total: number;
}

export interface ProjectHiddenContext {
  /** The snapshot of this arm. */
  snapshot: string;
  /** The port directory inside the snapshot. */
  portDir: string;
  /** Decrypted hidden check data, outside the snapshot and deleted after scoring. */
  hiddenFile: string;
  /** Common toolchain environment of the run. */
  env: NodeJS.ProcessEnv;
  /** Live processes in the trees of this task's agent runs (must be empty). */
  liveProcesses: () => ProcessInfo[];
}

export type ProjectHiddenChecks = (task: ProjectTask, ctx: ProjectHiddenContext) => Promise<ProjectHiddenCheckResult> | ProjectHiddenCheckResult;

export type ProjectHarnessTask = ProjectTask & HarnessTask & { pair: string };

export interface ProjectHarnessOptions {
  repoRoot: string;
  /** Coding agent driver: Codex CLI (default) or StepCode CLI. */
  driver?: "codex" | "step";
  /** Validated project tasks (src/bench/project-task.ts). */
  tasks: readonly ProjectTask[];
  taskSetDigest: string;
  toolkitCommit: string;
  config: DriverConfig & { version: string };
  approval: OwnerApproval;
  price: ModelPrice | undefined;
  iteration: number;
  repetitions: number;
  arms?: readonly Arm[];
  concurrency?: number;
  /** Base environment; toolchain paths come from it and `.env`. Default process.env. */
  env?: NodeJS.ProcessEnv;
  /** Private bench paths; default benchPaths(). */
  paths?: BenchPaths;
  /** Parent folder of agent workspaces; default TWINPORT_AGENT_ROOT or tmpdir()/tpw. */
  agentRoot?: string;
  /** Real Codex home holding auth.json. */
  realHome?: string;
  /** Real StepCode home holding auth.json; default realStepHome(). */
  stepRealHome?: string;
  /** Coding agent command; default resolveCodexCommand() for codex, resolveStepCommand() for step. */
  codex?: CodexCommand;
  /** StepCode command; default resolveStepCommand(). */
  step?: StepCommand;
  /** Runs the agent CLI's plugin commands; default defaultCodexCli(codex). */
  codexCli?: CodexCli;
  /** Runs one arm; default runCodex (or runStep for driver "step") with the project options. */
  run?: (options: RunCodexOptions) => Promise<CodexRunResult | StepRunResult>;
  /** Local source checkout per task; default clones the repository at the pinned commit. */
  source?: (task: ProjectTask) => string;
  /** Toolkit plugin source folder; default <repoRoot>/plugins/codex. */
  pluginSource?: string;
  /** MCP entry the shim starts; default <repoRoot>/dist/mcp/main.js. */
  mcpEntry?: string;
  /** Hidden checks, run only after every agent process of the task has exited. */
  hiddenChecks: ProjectHiddenChecks;
  /** Vault key of the hidden check data; default from the environment or `.env`. */
  vaultKey?: Buffer;
  /** Process lister of the task process trees; default systemProcesses. */
  listProcesses?: ProcessLister;
  /** User home the arm probe reads user skills from; default the real home. */
  userHome?: string;
  /** Called after each arm's snapshot, prompt and arm home are ready. */
  onPrepared?: (task: ProjectTask, arm: Arm, prepared: PreparedArm) => Promise<void> | void;
  /** Called just before each arm run starts, after both arms are prepared. Throwing stops the benchmark. */
  beforeStart?: () => void;
  /** Called after every save of a run record; the final save carries the score. */
  onRecord?: (record: RunRecord) => void;
  log?: (line: string) => void;
  now?: () => Date;
}

export interface ProjectHarnessResult extends HarnessResult {
  recordsPath: string;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function jsonFilesUnder(root: string, maxDepth = 8): string[] {
  const out: string[] = [];
  const visit = (dir: string, depth: number): void => {
    if (depth > maxDepth) return;
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) visit(full, depth + 1);
      else if (entry.isFile() && entry.name.endsWith(".json")) out.push(full);
    }
  };
  visit(root, 0);
  return out;
}

export interface CollectGateReportsOptions {
  snapshot: string;
  gateRunsDir?: string;
  /** Run directory the reports are copied into (under `gate-reports/`). */
  destination: string;
}

/**
 * Saves the project-level gate reports of a run: the rewrite check report in
 * the snapshot and the MCP gate reports under the run's gate directory.
 */
export function collectProjectGateReports(o: CollectGateReportsOptions): ProjectGateReport[] {
  const reports: ProjectGateReport[] = [];
  const outDir = join(o.destination, "gate-reports");
  const save = (source: ProjectGateReport["source"], file: string, name: string): void => {
    let bytes: Buffer;
    try {
      bytes = readFileSync(file);
    } catch {
      return;
    }
    mkdirSync(outDir, { recursive: true });
    const target = join(outDir, name);
    writeFileSync(target, bytes);
    const report: ProjectGateReport = {
      source,
      file: relative(o.destination, target).replace(/\\/g, "/"),
      digest: fileDigest(bytes),
    };
    try {
      const parsed: unknown = JSON.parse(bytes.toString("utf8"));
      if (isRecord(parsed)) {
        if (typeof parsed.decision === "string") report.decision = parsed.decision;
        for (const key of ["divergenceCount", "differenceCount", "differing"]) {
          if (typeof parsed[key] === "number" && Number.isFinite(parsed[key])) {
            report.divergenceCount = parsed[key] as number;
            break;
          }
        }
        if (Array.isArray(parsed.parts)) {
          report.failedParts = parsed.parts.filter((p) => isRecord(p) && p.decision === "failed").length;
        }
      }
    } catch {
      // Not JSON: the saved copy and its digest still name the report.
    }
    reports.push(report);
  };
  const rewriteReport = join(o.snapshot, ".rewa", "rewrite", "report.json");
  if (existsSync(rewriteReport)) save("rewrite-check", rewriteReport, "rewrite-report.json");
  if (o.gateRunsDir !== undefined && existsSync(o.gateRunsDir)) {
    const files = jsonFilesUnder(o.gateRunsDir).filter((file) => /(?:^|\/)(?:report|.*\.parity)\.json$/i.test(file.replace(/\\/g, "/")));
    files.forEach((file, i) => save("mcp-gate", file, `mcp-gate-${i + 1}-${basename(file)}`));
  }
  return reports;
}

/** Copies the MCP invocation log of the run's gate directory into the run directory, when present. */
export function collectMcpInvocations(gateRunsDir: string | undefined, destination: string): string | undefined {
  if (gateRunsDir === undefined) return undefined;
  const source = join(gateRunsDir, "mcp-invocations.jsonl");
  if (!existsSync(source)) return undefined;
  mkdirSync(destination, { recursive: true });
  const target = join(destination, "mcp-invocations.jsonl");
  writeFileSync(target, readFileSync(source));
  return target;
}

export interface ProjectCommandResult {
  exitCode: number;
  output: string;
}

/** Runs one argv command without a shell, in `cwd`, with the run's toolchain environment. */
export function runProjectCommand(argv: readonly string[], cwd: string, env: NodeJS.ProcessEnv): ProjectCommandResult {
  if (argv.length === 0) return { exitCode: 1, output: "empty command" };
  const result = spawnSync(argv[0]!, argv.slice(1), {
    cwd, env, encoding: "utf8", windowsHide: true, timeout: PROJECT_COMMAND_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024,
  });
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
  return { exitCode: result.status ?? 1, output };
}

function checkoutLicenceProblem(task: ProjectTask, checkout: string): string | undefined {
  let names: string[];
  try {
    names = readdirSync(checkout);
  } catch {
    return `${task.id}: source checkout is unreadable`;
  }
  const found = names.map((name) => [name, join(checkout, name)] as const)
    .some(([name, path]) => isLicenceFileName(name) && existsSync(path) && licenceMatches(task.spdx, readFileSync(path, "utf8")));
  return found ? undefined : `${task.id}: pinned checkout is missing a matching ${task.spdx} licence`;
}

/**
 * Runs the selected project tasks, one arm after the other, with the same
 * snapshot and prompt bytes. Hidden checks run in the scorer, after `afterTask`
 * stopped leftover processes and the vault confirmed every agent process of the
 * task has exited.
 */
export async function runProjectBenchmark(o: ProjectHarnessOptions): Promise<ProjectHarnessResult> {
  const root = resolve(o.repoRoot);
  const log = o.log ?? (() => {});
  const paths = o.paths ?? benchPaths();
  const recordsPath = join(paths.runs, "run-records.jsonl");
  if (o.tasks.length === 0) throw new Error("no project tasks to run");
  const driver = o.driver ?? "codex";
  const codex = driver === "codex" ? (o.codex ?? resolveCodexCommand()) : o.codex;
  const codexCli = driver === "codex" ? (o.codexCli ?? defaultCodexCli(codex!)) : o.codexCli;
  const step = driver === "step" ? (o.step ?? resolveStepCommand()) : o.step;
  const run: (options: RunCodexOptions) => Promise<CodexRunResult | StepRunResult> = o.run ?? (driver === "step"
    ? (options: RunCodexOptions) => runStep({
        taskId: options.taskId, arm: options.arm, prompt: options.prompt, model: options.model,
        reasoningEffort: options.reasoningEffort, snapshot: options.snapshot, armHome: options.armHome as StepArmHome,
        ...(options.transcriptDir === undefined ? {} : { transcriptDir: options.transcriptDir }),
        ...(options.wallLimitMs === undefined ? {} : { wallLimitMs: options.wallLimitMs }),
        ...(options.env === undefined ? {} : { env: options.env }),
        ...(options.onSpawn === undefined ? {} : { onSpawn: options.onSpawn }),
        ...(options.runId === undefined ? {} : { runId: options.runId }),
        repoRoot: root, heldOutPaths: [paths.private], step: step!,
      })
    : (options: RunCodexOptions) => runCodex({ ...options, repoRoot: root, heldOutPaths: [paths.private], codex: codex! }));
  const realHome = o.realHome ?? realCodexHome();
  const stepRealHomePath = o.stepRealHome ?? realStepHome();
  const baseEnv = o.env ?? process.env;
  const armEnv = benchToolchainEnv({ root, base: baseEnv, applyToProcess: o.env === undefined });
  const agentRoot = o.agentRoot ?? (process.env.TWINPORT_AGENT_ROOT?.trim() || join(tmpdir(), "tpw"));
  const workspaceParent = join(agentRoot, "w");
  const overlap = privateLocationProblems(paths.private, [
    { label: "benchmark repository", path: root },
    { label: "agent workspaces", path: workspaceParent },
  ]);
  if (overlap.length > 0) throw new Error(overlap.join("\n"));

  let vaultKey = o.vaultKey;
  let ownedKey = false;
  if (vaultKey === undefined) {
    const rawKey = (baseEnv[HELDOUT_KEY_ENV] ?? "").trim() || readEnvFileValue(join(root, ".env"), HELDOUT_KEY_ENV);
    if (!rawKey) throw new Error(`hidden check vault key ${HELDOUT_KEY_ENV} is unavailable`);
    vaultKey = parseHeldOutKey(rawKey);
    ownedKey = true;
  }
  const key = vaultKey;

  const pluginSource = o.pluginSource ?? join(root, "plugins", "codex");
  const mcpEntry = o.mcpEntry ?? join(root, "dist", "mcp", "main.js");
  if (!existsSync(mcpEntry)) throw new Error(`built MCP entry is missing (${mcpEntry})`);
  const release = lockLedger(join(paths.runs, "benchmark.lock"));
  let workspace: string | undefined;
  try {
    mkdirSync(workspaceParent, { recursive: true });
    const staging = workspace = mkdtempSync(join(workspaceParent, "r"));
    const armsHome = join(agentRoot, "h", basename(staging));
    const marketplaceRoot = join(armsHome, "marketplace");
    cpSync(join(root, ".agents", "plugins"), join(marketplaceRoot, ".agents", "plugins"), { recursive: true });
    cpSync(pluginSource, join(marketplaceRoot, "plugins", "codex"), { recursive: true });
    writeFileSync(join(marketplaceRoot, "plugins", "codex", ".mcp.json"), JSON.stringify({ mcpServers: {} }, null, 2) + "\n");

    const checkouts = new Map<string, string>();
    const checkoutProblems: string[] = [];
    for (const task of o.tasks) {
      try {
        let checkout = o.source?.(task);
        if (checkout === undefined) {
          checkout = join(staging, `source-${fileDigest(`${task.repo}\n${task.commit}`).slice(0, 20)}`);
          log(`cloning ${task.repo} at ${task.commit.slice(0, 12)}`);
          publicCheckout(task, checkout, staging, paths.cache);
        }
        const problem = checkoutLicenceProblem(task, checkout);
        if (problem !== undefined) throw new Error(problem);
        checkouts.set(task.id, checkout);
      } catch (error) {
        checkoutProblems.push(error instanceof Error ? error.message : `${task.id}: checkout validation failed`);
      }
    }
    if (checkoutProblems.length > 0) throw new Error(checkoutProblems.join("\n"));

    const processes = new HarnessProcesses(o.listProcesses);
    const loadedAdditions = toolkitLoadedEntries(pluginSource, TOOLKIT_PLUGIN_ID, TOOLKIT_MCP_NAME);
    const stepSkills: ArmEntry[] = skillsAt(join(pluginSource, "skills"), "user")
      .map((skill) => ({ ...skill, name: `skill:${skill.name}`, fingerprint: `loaded:${skill.fingerprint}` }));
    const stepToolkitEntries: ArmEntry[] = [{ scope: "user", kind: "mcp", name: TOOLKIT_MCP_NAME, fingerprint: "loaded" }, ...stepSkills];
    const tasks: ProjectHarnessTask[] = o.tasks.map((task) => ({ ...task, pair: projectPair(task) }));

    const result = await runBenchmark({
      config: o.config, approval: o.approval, price: o.price, tasks, select: () => true,
      taskSetDigest: o.taskSetDigest, toolkitCommit: o.toolkitCommit, iteration: o.iteration, repetitions: o.repetitions,
      toolkitEntries: driver === "step" ? stepToolkitEntries : [...TOOLKIT_ENTRIES, ...loadedAdditions],
      toolkitSkills: driver === "step" ? stepSkills : [...skillsAt(join(pluginSource, "skills"), "user"), ...loadedAdditions.filter((e) => e.kind === "skill")],
      agent: driver,
      arms: o.arms, concurrency: o.concurrency, log, now: o.now,
      ...(o.beforeStart === undefined ? {} : { beforeStart: o.beforeStart }),
      async prepare(task, arm, repetition) {
        // Opaque names: a snapshot's path does not say which task or arm it holds.
        const cell = fileDigest(`${staging}\n${task.id}\n${arm}\n${repetition}`).slice(0, 16);
        const snapshot = join(staging, `s-${cell}`);
        copyProjectSnapshot(checkouts.get(task.id)!, snapshot, task.snapshotExclusions);
        const armDir = join(armsHome, `h-${cell}`);
        let env: NodeJS.ProcessEnv = armEnv;
        let gateRunsDir: string | undefined;
        let armHome: ArmHome | StepArmHome;
        let probed: { inventory: ArmEntry[]; problem?: string };
        if (driver === "step") {
          if (arm === "baseline") {
            armHome = writeStepArmConfig({
              arm: "baseline", homeDir: armDir, forbiddenRoots: [root, staging], heldOutPaths: [paths.private],
              realHome: stepRealHomePath,
            });
          } else {
            gateRunsDir = join(armsHome, `g-${cell}`);
            mkdirSync(gateRunsDir, { recursive: true });
            const shimDir = join(armsHome, `b-${cell}`);
            writeMcpShim(shimDir, mcpEntry, gateRunsDir);
            env = withPathFirst(armEnv, shimDir);
            armHome = writeStepArmConfig({
              arm: "toolkit", homeDir: armDir, forbiddenRoots: [root, staging], heldOutPaths: [paths.private],
              realHome: stepRealHomePath,
              toolkit: { skillsDir: join(pluginSource, "skills"), mcpName: TOOLKIT_MCP_NAME },
            });
          }
          const stepHome = armHome as StepArmHome;
          probed = probeStepArmInventory({
            snapshot, homeDir: stepHome.homeDir, arm, env, step: step!,
            ...(stepHome.skillsDir === undefined ? {} : { skillsDir: stepHome.skillsDir }),
            heldOutPaths: [paths.private], keyValues: collectStepKeyValues({ env, root }),
            ...(arm === "toolkit" ? { expectMcp: TOOLKIT_MCP_NAME } : {}),
          });
        } else {
          if (arm === "baseline") {
            armHome = writeArmConfig({
              arm: "baseline", codexHome: armDir, forbiddenRoots: [root, staging], heldOutPaths: [paths.private],
              realHome, cli: codexCli, env,
            });
          } else {
            gateRunsDir = join(armsHome, `g-${cell}`);
            mkdirSync(gateRunsDir, { recursive: true });
            const shimDir = join(armsHome, `b-${cell}`);
            writeMcpShim(shimDir, mcpEntry, gateRunsDir);
            env = withPathFirst(armEnv, shimDir);
            armHome = writeArmConfig({
              arm: "toolkit", codexHome: armDir, forbiddenRoots: [root, staging], heldOutPaths: [paths.private],
              realHome, cli: codexCli, env,
              toolkit: { marketplaceRoot, pluginId: TOOLKIT_PLUGIN_ID, mcpName: TOOLKIT_MCP_NAME },
            });
            // The MCP server is registered once at user level with its tools pre-approved.
            appendFileSync(join(armHome.codexHome, "config.toml"),
              `\n[mcp_servers.${TOOLKIT_MCP_NAME}]\ncommand = "twinport-mcp"\nargs = []\nstartup_timeout_sec = 120\ndefault_tools_approval_mode = "approve"\n`);
          }
          probed = probeArmInventory({
            snapshot, codexHome: armHome.codexHome, env, codex: codex!, heldOutPaths: [paths.private],
            keyValues: collectKeyValues({ env, root }), expectMcp: arm === "toolkit" ? TOOLKIT_MCP_NAME : undefined, userHome: o.userHome,
          });
        }
        const prepared: PreparedArm = {
          prompt: projectTaskPrompt(task),
          snapshot, snapshotDigest: treeDigest(snapshot), armHome, env,
          inventory: probed.inventory,
          inventoryProblem: probed.problem === undefined ? undefined : `${arm} plugin, Skill or MCP configuration could not be inspected: ${probed.problem}`,
          gateRunsDir,
          transcriptDir: join(task.split === "test" ? paths.testSplit : paths.runs, "transcripts"),
          portDir: task.portContract.portDir,
        };
        await o.onPrepared?.(task, arm, prepared);
        return prepared;
      },
      onSpawn: (taskId, pid) => processes.add(taskId, pid),
      afterTask: (taskId) => processes.stopLeftovers(taskId),
      run,
      hasPort: (prepared) => prepared.portDir !== undefined && portPresent(join(prepared.snapshot, prepared.portDir)),
      score: async (record, task, prepared) => {
        const portDir = join(prepared.snapshot, task.portContract.portDir);
        const runDir = join(task.split === "test" ? paths.testSplit : paths.runs, record.runId);
        mkdirSync(runDir, { recursive: true });
        const artifacts: RunArtifacts = {};
        if (record.finalMessage !== undefined) {
          const file = join(runDir, "final-message.txt");
          writeFileSync(file, record.finalMessage, "utf8");
          artifacts.finalMessage = file;
        }
        const gateReports = collectProjectGateReports({ snapshot: prepared.snapshot, gateRunsDir: prepared.gateRunsDir, destination: runDir });
        record.projectGateReports = gateReports;
        if (gateReports.length > 0) {
          const file = join(runDir, "gate-reports.json");
          writeFileSync(file, JSON.stringify(gateReports, null, 2) + "\n", "utf8");
          artifacts.gateReports = file;
        }
        const mcpInvocations = collectMcpInvocations(prepared.gateRunsDir, runDir);
        if (mcpInvocations !== undefined) artifacts.mcpInvocations = mcpInvocations;

        const rewaSkillLoads = driver === "step" && typeof record.rewaSkillLoads === "number" ? record.rewaSkillLoads : 0;
        const rewaToolCalls = driver === "step" ? countRewaMcpCalls(prepared.gateRunsDir) : 0;
        if (driver === "step") {
          record.rewaSkillLoads = rewaSkillLoads;
          record.rewaToolCalls = rewaToolCalls;
        }
        const rewaNotUsed = driver === "step" && record.arm === "toolkit" && rewaSkillLoads === 0 && rewaToolCalls === 0;
        if (rewaNotUsed) log(`${task.id} ${record.arm}: REWA not used`);

        const present = portPresent(portDir);
        let build: ProjectRunDetails["build"] = "not run";
        let buildExitCode: number | undefined;
        let test: ProjectRunDetails["test"] = "not run";
        let testExitCode: number | undefined;
        if (record.status === "completed" && present) {
          const b = runProjectCommand(task.build, portDir, armEnv);
          build = b.exitCode === 0 ? "passed" : "failed";
          buildExitCode = b.exitCode;
          if (build === "passed") {
            const t = runProjectCommand(task.test, portDir, armEnv);
            test = t.exitCode === 0 ? "passed" : "failed";
            testExitCode = t.exitCode;
          }
        }

        let hidden: { passed: number; total: number } = { passed: 0, total: task.hiddenChecks.count };
        let hiddenRan = false;
        if (record.status === "completed" && present) {
          const checked = await withHeldOutTrace(task.id, async (hiddenFile) => {
            const live = processes.live(task.id);
            if (live.length > 0) throw new Error(`hidden checks of ${task.id} wait for ${live.length} live agent process(es)`);
            return await o.hiddenChecks(task, {
              snapshot: prepared.snapshot, portDir, hiddenFile, env: armEnv,
              liveProcesses: () => processes.live(task.id),
            });
          }, {
            paths, key, expectedDigest: task.hiddenChecks.digest,
            liveProcesses: () => processes.live(task.id),
          });
          if (!Number.isSafeInteger(checked.passed) || !Number.isSafeInteger(checked.total)
            || checked.passed < 0 || checked.passed > checked.total) {
            throw new Error(`${task.id} run ${record.runId}: invalid hidden check result`);
          }
          if (checked.total !== task.hiddenChecks.count) {
            throw new Error(`${task.id} run ${record.runId}: hidden checks ran ${checked.total}, the manifest states ${task.hiddenChecks.count}`);
          }
          hidden = { passed: checked.passed, total: checked.total };
          hiddenRan = true;
        }

        const details: ProjectRunDetails = {
          hiddenChecks: hidden, build,
          ...(buildExitCode === undefined ? {} : { buildExitCode }),
          test,
          ...(testExitCode === undefined ? {} : { testExitCode }),
          ...(driver === "step" ? { rewaSkillLoads, rewaToolCalls } : {}),
        };
        const hiddenFile = join(runDir, "hidden-checks.json");
        writeFileSync(hiddenFile, JSON.stringify({
          runId: record.runId, taskId: task.id, arm: record.arm, hiddenChecks: hidden, ran: hiddenRan,
          build, test,
          ...(driver === "step" ? { rewaSkillLoads, rewaToolCalls } : {}),
        }, null, 2) + "\n", "utf8");
        artifacts.hiddenChecks = hiddenFile;
        record.project = details;
        record.artifacts = artifacts;

        const failures = hidden.total - hidden.passed;
        const atParity = record.status === "completed" && present && build === "passed" && hiddenRan && hidden.total > 0 && failures === 0 && !rewaNotUsed;
        const reason = record.status !== "completed" ? "the run is kept as failed"
          : !present ? "the final port is missing"
            : build !== "passed" ? "the port does not build"
              : !hiddenRan ? "hidden checks did not run"
                : rewaNotUsed ? "REWA not used"
                  : atParity ? "hidden checks matched the original"
                    : `${failures} hidden check(s) differ`;
        return {
          scorerVersion: PROJECT_SCORER_VERSION,
          runId: record.runId, taskId: task.id, arm: record.arm, pair: task.pair, unit: task.id,
          heldOutDigest: task.hiddenChecks.digest,
          runStatus: record.status,
          port: present ? "present" : "missing",
          build,
          ...(buildExitCode === undefined ? {} : { buildExitCode }),
          casesReplayed: hiddenRan ? hidden.total : 0,
          heldOutDivergences: hiddenRan ? failures : 0,
          nondeterminism: 0,
          atParity,
          reason,
          tests: { passed: hiddenRan ? hidden.passed : 0, total: hidden.total, source: hiddenRan ? "run" : "not run" },
          divergencesCaught: record.arm === "baseline" ? "not applicable" : 0,
          escapedDivergences: record.status === "completed" && present && record.exitCode === 0 ? (hiddenRan ? failures : 0) : 0,
        } satisfies ScoreRecord;
      },
      previous: () => readRunRecords(recordsPath),
      save: (record) => {
        saveRunRecord(recordsPath, record);
        o.onRecord?.(record);
      },
    });
    return { ...result, recordsPath };
  } finally {
    try {
      if (ownedKey) key.fill(0);
      if (workspace) rmSync(workspace, { recursive: true, force: true, maxRetries: 3, retryDelay: 150 });
      if (workspace) rmSync(join(agentRoot, "h", basename(workspace)), { recursive: true, force: true, maxRetries: 3, retryDelay: 150 });
    } finally {
      release();
    }
  }
}
