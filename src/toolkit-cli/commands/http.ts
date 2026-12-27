// `rewa http record | check | capture | import | verify`: a web server and its
// port get the same requests, and everything a client can see of the answers
// is compared.

import { existsSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { currentKeyValues } from "../../config.js";
import { redact } from "../../redact.js";
import { AppUsageError } from "../../rewa/app/config.js";
import { AppRefusal } from "../../rewa/app/snapshot.js";
import { type Capture, startCapture } from "../../rewa/http/capture.js";
import { USUAL_EXTRA, checkHttp } from "../../rewa/http/check.js";
import { asks } from "../../rewa/http/client.js";
import { EXAMPLE_HTTP_CONFIG, HttpUsageError, loadHttpConfig } from "../../rewa/http/config.js";
import { verifyHttpReceipt } from "../../rewa/http/receipt.js";
import { plural, recordHttp } from "../../rewa/http/record.js";
import { checkJson, checkText, recordText, saveLast, seenFrom, verifyText } from "../../rewa/http/report.js";
import { type HttpServer, ServerDown, endServers, makeBox, resetData, startServer } from "../../rewa/http/servers.js";
import { paint } from "../../ui.js";
import type { CommandContext, CommandSpec, FlagValues } from "../command.js";
import { progressLine } from "../gate-progress.js";
import { CliStop } from "../shared.js";
import { rewaRunId } from "./check.js";

const CONFIG = "rewa.http.json";
const MOST_EXTRA = 5_000;

const configFlag = { name: "config", kind: "file", value: "<file>", description: `rewa.http/1 configuration (JSON). Default: ${CONFIG} in this folder.`, example: `--config ${CONFIG}` } as const;
const jsonFlag = { name: "json", kind: "boolean", description: "Print one JSON document and no progress." } as const;
const RECORD_DEFAULT = "Default: .rewa/http-record next to the configuration, or .rewa/http-record-admin for one named rewa.http.admin.json.";
const recordedFlag = { name: "recorded", kind: "dir", value: "<dir>", description: `Record folder from http record. ${RECORD_DEFAULT}`, example: "--recorded .rewa/http-record" } as const;

function configOf(flags: FlagValues, ctx: CommandContext): string {
  if (flags.config !== undefined) return flags.config as string;
  const path = join(ctx.cwd, CONFIG);
  if (!existsSync(path)) throw new CliStop(2, `there is no ${CONFIG} in this folder. Write one, for example:\n  ${EXAMPLE_HTTP_CONFIG}\nOr name another file with --config <file>`);
  return path;
}

const SIGNALS = { SIGINT: 130, SIGTERM: 143, SIGHUP: 129 } as const;

/** Calls `end` once when the run is interrupted. Returns what takes the handlers away again. */
function onInterrupt(end: (code: number) => void): () => void {
  const handlers = Object.entries(SIGNALS).map(([signal, code]) => {
    const f = (): void => end(code);
    process.once(signal, f);
    return () => process.removeListener(signal, f);
  });
  return () => handlers.forEach((remove) => remove());
}

/** Runs `f` with its mistakes as exit codes. A run that is interrupted leaves no server behind. */
export async function guarded<T>(f: () => Promise<T>): Promise<T> {
  const done = onInterrupt((code) => {
    endServers();
    process.exit(code);
  });
  try {
    return await f();
  } catch (e) {
    if (e instanceof HttpUsageError || e instanceof AppUsageError) throw new CliStop(2, e.message);
    if (e instanceof AppRefusal) throw new CliStop(3, e.message);
    if (e instanceof ServerDown) throw new CliStop(3, [e.message, ...e.log.map((l) => `    ${l}`), e.next].join("\n"));
    throw e;
  } finally {
    done();
  }
}

/** One line per step on stderr; none with `--json`. */
export async function withProgress<T>(flags: FlagValues, ctx: CommandContext, f: (log: (line: string) => void) => Promise<T>): Promise<T> {
  const live = process.stderr.isTTY === true && ctx.env.TERM !== "dumb";
  const line = progressLine(flags.json === true ? () => {} : ctx.io.err, live);
  try {
    return await guarded(() => f((text) => line.say(text)));
  } finally {
    line.end();
  }
}

export const print = (ctx: CommandContext, text: string): void => ctx.io.out(redact(text, currentKeyValues()));
export const document = (value: object): string => `${JSON.stringify(value, null, 1)}\n`;

export const httpRecordCommand: CommandSpec = {
  name: "http record",
  summary: "send the requests to the original server twice and keep its answers; exit 0 recorded, 3 not possible",
  usesLlm: false,
  flags: [
    configFlag,
    { name: "out", kind: "path", value: "<dir>", description: `Record folder. ${RECORD_DEFAULT}`, example: "--out .rewa/http-record" },
    jsonFlag,
  ],
  examples: [`http record --config ${CONFIG}`, `http record --config ${CONFIG} --out .rewa/http-record --json`],
  async run(flags, ctx) {
    const config = configOf(flags, ctx);
    const r = await withProgress(flags, ctx, (log) => recordHttp(config, { ...(flags.out === undefined ? {} : { out: flags.out as string }), log }));
    print(ctx, flags.json === true ? document({ schema: "rewa.http-record-result/1", ...r }) : recordText(r, { cwd: ctx.cwd, paint }, config));
    return r.exitCode;
  },
};

export const httpCheckCommand: CommandSpec = {
  name: "http check",
  summary: "build the port, send it the same requests and compare status, headers, cookies, bodies and files; exit 0 passed, 1 different, 3 incomplete",
  usesLlm: false,
  flags: [
    configFlag,
    { name: "extra", kind: "int", value: "<n>", description: `Extra requests that REWA makes from the recorded ones: a missing field, an unknown id, broken JSON. Default: ${USUAL_EXTRA.least} to ${USUAL_EXTRA.most}, as many as the original answers in ${USUAL_EXTRA.ms / 1000} seconds; 0 for none.`, example: "--extra 1000" },
    { name: "seed", kind: "int", value: "<n>", description: "Another number gives other extra requests. Default: 1.", example: "--seed 2" },
    recordedFlag,
    { name: "runs-dir", kind: "path", value: "<dir>", description: "Parent of the folder with the report and the receipt. Default: .rewa/runs next to the configuration.", example: "--runs-dir runs" },
    jsonFlag,
  ],
  examples: [`http check --config ${CONFIG}`, `http check --config ${CONFIG} --extra 1000 --json`],
  async run(flags, ctx) {
    const config = configOf(flags, ctx);
    const extra = flags.extra as number | undefined;
    if (extra !== undefined && (extra < 0 || extra > MOST_EXTRA)) throw new CliStop(2, `--extra must be a number from 0 to ${MOST_EXTRA}`);
    const r = await withProgress(flags, ctx, (log) =>
      checkHttp(config, {
        ...(extra === undefined ? {} : { extra }),
        ...(flags.seed === undefined ? {} : { seed: flags.seed as number }),
        ...(flags.recorded === undefined ? {} : { recorded: flags.recorded as string }),
        ...(flags["runs-dir"] === undefined ? {} : { runsDir: flags["runs-dir"] as string }),
        runId: rewaRunId(ctx, "http"),
        log,
      }),
    );
    const saved = saveLast(ctx.cwd, "http.json", document(r), currentKeyValues());
    print(ctx, flags.json === true ? document(checkJson(r)) : checkText(r, { cwd: ctx.cwd, paint, saved }));
    return r.exitCode;
  },
};

export const httpVerifyCommand: CommandSpec = {
  name: "http verify",
  summary: "check a receipt of http check against the files, and send the requests again when it says passed; exit 0 passed, 1 different, 3 incomplete, 4 invalid",
  usesLlm: false,
  flags: [{ name: "receipt", kind: "file", value: "<file>", description: "receipt.json written by http check.", required: true, example: "--receipt .rewa/runs/http-ID/receipt.json" }, jsonFlag],
  examples: ["http verify --receipt .rewa/runs/http-ID/receipt.json"],
  async run(flags, ctx) {
    const r = await withProgress(flags, ctx, (log) => verifyHttpReceipt(flags.receipt as string, log));
    print(ctx, flags.json === true ? document({ ...r, receipt: seenFrom(ctx.cwd, r.receipt) }) : verifyText(r, { paint }));
    return r.exitCode;
  },
};

/** What to do with a new requests file. */
function afterwards(ctx: CommandContext, file: string, notes: readonly string[]): string {
  const config = join(ctx.cwd, CONFIG);
  const own = seenFrom(ctx.cwd, file);
  let named = resolve(file);
  try {
    named = loadHttpConfig(config, { newRequests: true }).requestsFile;
  } catch {
    // There is none yet, or its own command says what is wrong with it.
  }
  const next = !existsSync(config)
    ? `write ${CONFIG} next to it and run rewa http record. An example:\n  ${EXAMPLE_HTTP_CONFIG.replace("requests.jsonl", own)}`
    : named === resolve(file)
      ? `rewa http record --config ${CONFIG} shows what the original answers.`
      : `write "requests": ${JSON.stringify(own)} in ${CONFIG}. Then rewa http record --config ${CONFIG} shows what the original answers.`;
  return `${notes.map((n) => `${paint("warn", "!")} ${n}\n`).join("")}${notes.length === 0 ? "" : "\n"}Next: ${next}\n`;
}

export const httpCaptureCommand: CommandSpec = {
  name: "http capture",
  summary: "stand between your app and the original server, and write what passes to a requests file until Ctrl+C",
  usesLlm: false,
  flags: [
    { name: "to", kind: "string", value: "<address>", description: "Where the original listens. Without it, REWA starts the original of the configuration with fresh data.", example: "--to http://127.0.0.1:3000" },
    configFlag,
    { name: "listen", kind: "int", value: "<port>", description: "Port to use instead of the original's. Default: 4000.", example: "--listen 4000" },
    { name: "out", kind: "path", value: "<file>", description: "Requests file to write; it must not exist yet. Default: the one of the configuration, or requests.jsonl.", example: "--out requests.jsonl" },
  ],
  examples: ["http capture --to http://127.0.0.1:3000 --listen 4000 --out requests.jsonl", `http capture --config ${CONFIG}`],
  async run(flags, ctx) {
    const listen = (flags.listen as number | undefined) ?? 4000;
    if (listen < 0 || listen > 65_535) throw new CliStop(2, "--listen must be a port from 1 to 65535");
    const own = flags.to === undefined ? await guarded(async () => loadHttpConfig(configOf(flags, ctx), { newRequests: true })) : undefined;
    const out = (flags.out as string | undefined) ?? own?.requestsFile ?? join(ctx.cwd, "requests.jsonl");
    let server: HttpServer | undefined;
    let capture: Capture | undefined;
    const box = own === undefined ? undefined : makeBox(own);
    try {
      capture = await guarded(async () => {
        if (own !== undefined) {
          await resetData(own, "source");
          server = await startServer({ config: own, side: "source", box: box!, ask: asks });
        }
        const to = (flags.to as string | undefined) ?? `http://${server!.host.includes(":") ? `[${server!.host}]` : server!.host}:${server!.port}`;
        return startCapture({ to, listen, out, log: (l) => ctx.io.err(`${l}\n`) });
      });
      ctx.io.out(`${paint("good", `Listening on ${capture.url}`)}\nUse your app or run its tests with this address instead of the original's. Press Ctrl+C when you are done.\n\n`);
      let done = (): void => undefined;
      await new Promise<void>((end) => (done = onInterrupt(() => end())));
      done();
      const s = await capture.stop();
      capture = undefined;
      if (s.requests === 0) {
        rmSync(s.file, { force: true });
        ctx.io.out(`\n${paint("warn", "! No request came in, so nothing was written.")}\nOpen the address above in your browser, or let your app use it as its server.\n`);
        return 3;
      }
      ctx.io.out(`\n${paint("good", `✓ Wrote ${plural(s.requests, "request")} to ${seenFrom(ctx.cwd, s.file)}`)}${s.repeats === 0 ? "" : `   ${plural(s.repeats, "repeat")} left out`}\n\n${afterwards(ctx, s.file, [...s.notes, "The file holds what was typed, passwords included. Use test accounts only."])}`);
      return 0;
    } finally {
      await capture?.stop();
      await server?.stop();
      box?.dispose();
    }
  },
};

export const httpImportCommand: CommandSpec = {
  name: "http import",
  summary: "write one valid request for each operation of an OpenAPI or Swagger file",
  usesLlm: false,
  flags: [
    { name: "openapi", kind: "file", value: "<file>", description: "OpenAPI 3 or Swagger 2 description, JSON or YAML.", required: true, example: "--openapi openapi.json" },
    { name: "out", kind: "path", value: "<file>", description: "Requests file to write; it must not exist yet. Default: requests.jsonl.", example: "--out requests.jsonl" },
  ],
  examples: ["http import --openapi openapi.json --out requests.jsonl"],
  async run(flags, ctx) {
    // The YAML reader takes 60 ms to load, and every other command would wait for it.
    const { importOpenApi } = await import("../../rewa/http/openapi.js");
    const s = await guarded(async () => importOpenApi(flags.openapi as string, (flags.out as string | undefined) ?? join(ctx.cwd, "requests.jsonl")));
    ctx.io.out(`${paint("good", `✓ Wrote ${plural(s.requests, "request")} to ${seenFrom(ctx.cwd, s.file)}`)}\n\n${afterwards(ctx, s.file, s.notes)}`);
    return 0;
  },
};

export const HTTP_COMMANDS: readonly CommandSpec[] = [httpRecordCommand, httpCheckCommand, httpCaptureCommand, httpImportCommand, httpVerifyCommand];
