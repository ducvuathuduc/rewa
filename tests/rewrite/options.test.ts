// Which commands and options a program has, by its help text and by its source.

import { describe, expect, it } from "vitest";
import { choicesIn, choicesOfHelp, isHelp } from "../../src/rewrite/options.js";

const inHelp = (text: string): string[] => choicesOfHelp(text, "").map((c) => `${c.kind} ${c.names.join(" ")}`);
const inSource = (file: string, text: string, ...own: string[]): string[] => choicesIn(new Map([[file, text]]), new Set(own)).map((c) => `${c.kind} ${c.names.join(" ")}`);

describe("a program of several files", () => {
  it("declares the options that a module adds to the parser of another one", () => {
    const of = (more: string) => choicesIn(new Map([["tool.py", 'import argparse\nfrom more import add\np = argparse.ArgumentParser()\np.add_argument("--width")\nadd(p)\n'], ["more.py", more]]), new Set()).map((c) => c.names.join(" "));
    expect(of('def add(parser):\n    parser.add_argument("-d", "--deep")\n')).toEqual(["--width", "--deep -d"]);
    // The options of a browser that the program starts are none of its own.
    expect(of('from selenium import webdriver\noptions = webdriver.ChromeOptions()\noptions.add_argument("--headless")\n')).toEqual(["--width"]);
  });
});

describe("the help text of a program", () => {
  it("reads what commander prints", () => {
    expect(inHelp(`Usage: todo [options] [command]

A list of tasks

Options:
  -V, --version         output the version number
  -f, --file <path>     where the tasks are (default:
                        "tasks.json")
  --no-color            print plain text
  -h, --help            display help for command

Commands:
  add|a [options] <text>  add a task
  list                    show all tasks, for example
                          the open ones
  help [command]          display help for command
`)).toEqual(["option --version -V", "option --file -f", "option --no-color", "option --help -h", "command add a", "command list", "command help"]);
  });

  it("reads what yargs prints, with the program in front of each command", () => {
    expect(inHelp(`cli.js <command>

Usage: cli.js <command> [options]

Commands:
  cli.js add <text>  Add a task          [aliases: a]
  cli.js list        Show all tasks

Options:
      --version  Show version number  [boolean]
  -p, --port     Set port             [default: 3000]
`)).toEqual(["option --version", "option --port -p", "command add", "command list"]);
  });

  it("reads what argparse prints", () => {
    expect(inHelp(`usage: todo [-h] [--level {low,high}] {add,list} ...

positional arguments:
  {add,list}
    add                add a task
    list               show all tasks

options:
  -h, --help           show this help message and exit
  --level {low,high}   how much to print
`)).toEqual(["command add", "command list", "option --help -h", "option --level"]);
  });

  it("reads what click, cobra, clap and the flag package of Go print", () => {
    expect(inHelp("Usage: app [OPTIONS] COMMAND [ARGS]...\n\nOptions:\n  --debug / --no-debug\n  --help                Show this message and exit.\n\nCommands:\n  init-db  Create the tables.\n  run      Start it.\n")).toEqual(["option --debug --no-debug", "option --help", "command init-db", "command run"]);
    expect(inHelp("Usage:\n  tool [flags]\n  tool [command]\n\nAvailable Commands:\n  completion  Generate the autocompletion script\n  sync        Copy the files\n\nFlags:\n  -h, --help          help for tool\n      --token string  who asks\n\nUse \"tool [command] --help\" for more information.\n")).toEqual(["option --help -h", "option --token", "command completion", "command sync"]);
    expect(inHelp("Usage: grep [OPTIONS] <PATTERN>\n\nArguments:\n  <PATTERN>  what to find\n\nOptions:\n  -i, --ignore-case\n          Letters of both cases are the same\n  -A <N>  Lines behind a hit\n")).toEqual(["option --ignore-case -i", "option -A"]);
    expect(inHelp("Usage of server:\n  -addr string\n    \taddress to listen on (default \":80\")\n  -v\tprint more\n")).toEqual(["option -addr", "option -v"]);
  });

  it("takes no other output for one", () => {
    expect(isHelp(["report"], "Total\n  -5 lines\nOptions: none\n")).toBe(false);
    expect(isHelp(["--help"], "Usage: x\n")).toBe(true);
    expect(isHelp([], "\nUsage: x <file>\n")).toBe(true);
    expect(inHelp("Usage: sum <number>...\n\nAdds numbers. Examples:\n  sum -1 -2\n  sum 5\n")).toEqual([]);
  });
});

describe("the source of a program", () => {
  it.each([
    ["commander", "cli.js", 'import { program } from "commander";\nprogram.option("-f, --force", "yes to all").requiredOption("--to <language>");\nprogram.command("add <name>").alias("a").option("--first");\n// program.command("gone")\n', ["option --force -f", "option --to", "option --first", "command add"]],
    ["yargs", "cli.js", 'const yargs = require("yargs");\nyargs.options({\n  port: { alias: "p", default: 3000 },\n  "read-only": { alias: "ro" },\n}).command("serve", "start it").option("host", { alias: "H" });\n', ["command serve", "option --host -H", "option --port -p", "option --read-only --ro"]],
    ["parseArgs of Node", "cli.ts", 'import { parseArgs } from "node:util";\nconst { values } = parseArgs({ allowPositionals: true, options: { out: { type: "string", short: "o" }, all: { type: "boolean" } } });\n', ["option --out -o", "option --all"]],
    ["words that it compares itself", "cli.js", 'const [cmd, ...rest] = process.argv.slice(2);\nif (cmd === "add") add(rest);\nelse if (cmd === "list") list();\nfor (const a of rest) {\n  if (a === "-v" || a === "--verbose") more = true;\n  else if (a.startsWith("--out=")) out = a;\n}\nspawn("git", ["commit", "--amend"]);\n', ["option --verbose -v", "option --out", "command add", "command list"]],
    ["argparse", "cli.py", 'import argparse\np = argparse.ArgumentParser()\np.add_argument("name")\np.add_argument("-n", "--dry-run", action="store_true", help="do not --write anything")\nsub = p.add_subparsers()\nsub.add_parser("add")\n', ["option --dry-run -n", "command add"]],
    ["click", "cli.py", 'import click\n@click.group()\ndef cli(): pass\n@cli.command()\n@click.option("--count", "-c", default=1)\ndef say_hello(count): pass\n@cli.command("bye")\ndef leave(): pass\n', ["option --count -c", "command say-hello", "command bye"]],
    ["a typer app with one command, which has no name", "cli.py", 'import typer\napp = typer.Typer()\n@app.command()\ndef main(name: str): pass\n', []],
    ["cobra", "root.go", 'package cmd\nimport "github.com/spf13/cobra"\nvar rootCmd = &cobra.Command{\n\tUse: "tool",\n}\nvar syncCmd = &cobra.Command{\n\tUse:   "sync [folder]",\n\tShort: "Copy",\n}\nfunc init() {\n\tsyncCmd.Flags().StringVarP(&to, "to", "t", "", "where")\n\trootCmd.PersistentFlags().Bool("debug", false, "more")\n}\n', ["option --to -t", "option --debug", "command sync"]],
    ["the flag package of Go", "main.go", 'package main\nimport "flag"\nvar addr = flag.String("addr", ":80", "address")\nfunc main() { flag.BoolVar(&v, "v", false, "more"); flag.Parse() }\n', ["option -addr", "option -v"]],
    ["picocli", "App.java", 'import picocli.CommandLine.*;\n@Command(name = "app", subcommands = { Add.class })\nclass App { @Option(names = {"-f", "--force"}, description = "no --questions") boolean f; }\n@Command(name = "add") class Add {}\n', ["option --force -f", "command add"]],
    ["OptionParser", "tool.rb", 'require "optparse"\nOptionParser.new do |opts|\n  opts.on("-r", "--require LIB", "a library") do |x| end\n  opts.on_tail("-h", "--help", "this text") { puts opts }\nend\n', ["option --require -r", "option --help -h"]],
    ["Symfony Console", "Add.php", '<?php\nuse Symfony\\Component\\Console\\Command\\Command;\n#[AsCommand(name: "task:add")]\nclass Add extends Command { function configure() { $this->addOption("force", "f", InputOption::VALUE_NONE); } }\n', ["option --force -f", "command task:add"]],
    ["System.CommandLine", "Program.cs", 'using System.CommandLine;\nvar all = new Option<bool>("--all", "every one");\nvar add = new Command("add", "one more");\n', ["option --all", "command add"]],
    ["C", "main.c", '#include <string.h>\nint main(int argc, char *argv[]) {\n  if (strcmp(argv[1], "add") == 0) return add();\n  if (!strcmp(argv[2], "--force") || !strcmp(argv[2], "-f")) force = 1;\n}\n', ["option --force -f", "command add"]],
  ])("finds what %s declares", (_, file, text, found) => {
    expect(inSource(file, text, "app", "tool")).toEqual(found);
  });

  it("names nothing that belongs to another program", () => {
    expect(inSource("run.js", 'const { execFile } = require("node:child_process");\nconst args = ["--version"];\nif (x === "-inf" || kind === "--") execFile("git", ["log", "--oneline", ...args]);\ncache.get("--key");\n')).toEqual([]);
    expect(inSource("db.js", 'await db.command("ping");\nprogram.option("x");\n')).toEqual([]);
    expect(inSource("play.js", 'function play(argv) { switch (state.command) { case "jump": jump(); } }\n')).toEqual([]);
  });
});
