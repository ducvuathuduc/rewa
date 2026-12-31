// The original: puts the words of each line into columns.
import { readFileSync, writeFileSync } from "node:fs";

const args = process.argv.slice(2);
const prefix = process.env.COLS_PREFIX ?? "";
const files = [];
let width = 6;
let sep = " ";
let upper = false;
let out;

function fail(why, code) {
  console.error(`cols: ${why}`);
  process.exit(code);
}

for (let i = 0; i < args.length; i++) {
  let name = args[i];
  let value;
  const at = name.startsWith("--") ? name.indexOf("=") : -1;
  if (at > 0) [name, value] = [name.slice(0, at), name.slice(at + 1)];
  const take = () => value ?? args[++i] ?? fail(`${name} needs a value`, 2);
  if (name === "--width") {
    const given = take();
    if (!/^[0-9]+$/.test(given)) fail(`${given} is no width`, 2);
    width = Number(given);
  } else if (name === "--sep") sep = take();
  else if (name === "--out") out = take();
  else if (name === "--upper") upper = true;
  else if (name.startsWith("--")) fail(`unknown option ${name}`, 2);
  else files.push(name);
}

let text;
try {
  text = readFileSync(files[0] ?? 0, "utf8");
} catch {
  fail(`cannot read ${files[0]}`, 1);
}
const lines = text.split("\n");
if (lines.at(-1) === "") lines.pop();
let said = lines.map((line) => `${line.split(sep).map((word) => word.padEnd(width)).join("|")}\n`).join("");
if (upper) said = said.toUpperCase();
said = prefix + said;
try {
  if (out === undefined) process.stdout.write(said);
  else writeFileSync(out, said);
} catch {
  fail(`cannot write ${out}`, 1);
}
