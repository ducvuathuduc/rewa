// The side-effect guard that every run of an original shares: code that changes files or a database, starts programs
// or talks to other computers is never called with values that REWA made up.

import { bodyOf } from "../adapters/lang/literals.js";

/** The words with a small or a capital letter in front: `remove` and `Remove`. */
const either = (words: string): string => words.split("|").map((w) => `[${w[0]!.toUpperCase()}${w[0]}]${w.slice(1)}`).join("|");

/**
 * Code that changes files or a database, starts programs or talks to other computers, in any language. A check of a
 * whole project calls every function it finds, with values such as "" and ".": never one that could delete something.
 */
export const ACTS = new RegExp(
  [
    // Files, by names that mean nothing else.
    String.raw`\b(?:${either("unlink|rmdir|rmtree|rimraf|mkdir|mkdtemp|writeFile|appendFile|copyFile|createWriteStream|ftruncate|fwrite|fputs|deleteRecursively|writeAsString|writeAsBytes|writeText|writeBytes")}|makedirs|file_put_contents|write_text|write_bytes|FileWriter|FileOutputStream|StreamWriter|ofstream|FileUtils|OpenOptions|O_(?:WRONLY|RDWR|CREATE|APPEND|TRUNC))`,
    String.raw`\b(?:rm|cp|rename|truncate|chmod|chown|symlink|link|delete|create)Sync\b|\bawait\s+(?:rm|cp|rename|truncate|chmod|symlink)\s*\(`,
    // Names that others use as well, so what stands before or in them counts.
    String.raw`\b(?:fs|fsp|fse|fsPromises|os|shutil|File|Files|IO|Directory|filesystem)\s*(?:\.|::)\s*(?:promises\.)?(?:${either("rm|cp|remove|delete|rename|move|copy|create|write|append|output|empty|truncate|chmod|chown|symlink|link|replace|touch|system|popen|exec|spawn|kill")})`,
    String.raw`\b(?:path|Path(?:\([^()]*\))?)\s*\.\s*(?:rename|touch|chmod|symlink_to)|\.(?:${either("delete")})\s*\(\s*\)|\.(?:renameTo|createNewFile)\s*\(|\bremove\(\w+\.c_str\(\)\)|(?<![\w$>:])(?:rename|copy|touch|chmod|symlink)\s*\(\s*\$`,
    String.raw`\bf?open\s*\([^()]*,\s*["'][rwaxb+]*[wax+][rwaxb+]*["']`,
    // Databases.
    String.raw`\b(?:INSERT\s+INTO|DELETE\s+FROM|UPDATE\s+\S+\s+SET|(?:CREATE|DROP|ALTER|TRUNCATE)\s+TABLE)\b`,
    String.raw`\b(?:db|database|conn|connection|cur|cursor|session|tx|trx|pool|client|pdo|mysqli|stmt|statement|knex)\s*(?:\.|->)\s*(?:${either("exec|execute|query|run|commit|add|insert|update|delete|merge|flush|save")})\w*\s*\(`,
    String.raw`\.(?:save|destroy|commit|(?:insert|update|delete)(?:One|Many)|find(?:One|ById)And\w+|bulkWrite|bulk_(?:create|update)|(?:get|update)_or_create|executemany|executescript|executeUpdate|ExecuteNonQuery|SaveChanges\w*|saveAll)\s*\(|\.(?:save|create|update|destroy)!|\.(?:delete|update|destroy)_all\b`,
    // Programs and other computers.
    String.raw`\bchild_process\b|(?<![.\w])(?:exec|execSync|execFile|execFileSync|spawn|spawnSync|fork|system|popen|shell_exec|passthru|proc_open)\s*\((?![^()]*\)[^;{}]*\{)|(?<![.\w"'])system\s+["']|\bsubprocess\b|\.(?:spawn|spawnSync|execSync|execFile|execFileSync)\s*\(|\bexeca\w*\s*\(|\bshell\.open(?:External|Path)\b|\bwebbrowser\.open|\bos\.startfile\b|ProcessBuilder|getRuntime\(\)\.exec|\bProcess\.(?:${either("start|run")})|\bexec\.Command|\bCommand::new`,
    String.raw`(?<![.\w])fetch\s*\(\s*[^)\s]|\baxios\b|XMLHttpRequest|WebSocket|\bhttps?\.(?:${either("get|request|post|put|createServer|listenAndServe")})|\brequests\.(?:get|post|put|patch|delete|head|request|Session)\b|\burllib|\bhttpx\b|\baiohttp\b|HttpClient|HttpURLConnection|\bsocket\.|\bnet\.(?:Dial|Listen|connect|createConnection|createServer)|\breqwest\b|\bcurl_|Net::HTTP|\.listen\s*\(|\bsmtplib\b|\b(?:sendMail|send_mail)\b`,
  ].join("|"),
);

const USED = /([A-Za-z_$][\w$]*)\s*\(|(?<=[(,]\s*)([A-Za-z_$][\w$]*)(?=\s*[,)])/g;
/** As many bodies as a run follows; a circle of calls stops at this. */
const MOST_BODIES = 200;
const MOST_TEXT = 200_000;

/** The whole class of `name`, from its declaration to the first line that is no longer part of it. */
function classText(code: string, name: string): string | undefined {
  const lines = code.split(/\r?\n/);
  const deep = (l: string): number => l.length - l.trimStart().length;
  const at = lines.findIndex((l) => new RegExp(`^\\s*(?:export\\s+)?(?:default\\s+)?(?:[\\w.]+\\s*=\\s*)?class\\s+${name.replace(/[^\w]/g, "\\$&")}\\b`).test(l));
  if (at < 0) return undefined;
  const end = lines.findIndex((l, i) => i > at && l.trim() !== "" && deep(l) <= deep(lines[at]!) && !/^\s*[)\]}]/.test(l));
  return lines.slice(at, end < 0 ? undefined : end).join("\n");
}

/**
 * Whether calling `symbol` may change files or a database, start programs or use the network, as far as this file
 * shows: its own body, the class of a method, and the functions that these call or hand on. The guard errs on the
 * side of refusing a function when the code cannot be followed.
 */
export function sideEffectsIn(code: string, symbol: string, method = false): boolean {
  const at = symbol.lastIndexOf(".");
  const name = at < 0 ? symbol : symbol.slice(at + 1);
  const cls = method && at > 0 ? symbol.slice(0, at) : undefined;
  const begin = (cls === undefined ? undefined : classText(code, cls)) ?? bodyOf(code, name) ?? code;
  const texts = [begin];
  const seen = new Set<string>([name, ...(cls === undefined ? [] : [cls])]);
  const skip = /(?:(?:super\s*\(\s*\)|self|this)\s*\.\s*#?|\b(?:def|function|fn|func|fun|class|interface|struct|enum|type)\s+)$/;
  for (let i = 0; i < texts.length && texts.length < MOST_BODIES; i++) {
    const text = texts[i]!;
    for (const match of text.matchAll(USED)) {
      if (skip.test(text.slice(0, match.index))) continue;
      const next = match[1] ?? match[2]!;
      if (seen.has(next)) continue;
      seen.add(next);
      const body = bodyOf(code, next);
      if (body !== undefined && body.length <= MOST_TEXT) texts.push(body);
    }
  }
  return ACTS.test(texts.join("\n"));
}
