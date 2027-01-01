// What typed text means: commands with their missing values, a wrong name, and
// plain words that ask for a rewrite or a check.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { demoCommand, doctorCommand, setupCommand } from "../src/setup/commands.js";
import { hookCommand } from "../src/setup/hooks.js";
import { REWA_COMMANDS } from "../src/toolkit-cli.js";
import { findCommand, parseFlags } from "../src/toolkit-cli/command.js";
import { HTTP_COMMANDS } from "../src/toolkit-cli/commands/http.js";
import { measureCommand } from "../src/toolkit-cli/commands/measure.js";
import { REWRITE_COMMANDS } from "../src/toolkit-cli/commands/rewrite.js";
import { repoCommand } from "../src/toolkit-cli/repo.js";
import { CLI_NAMES } from "../src/tui/cli-names.js";
import { type Facts, type HomeCommand, answered, argvOf, lineOf, matchOf, matching, meant, nextAsk, wishOf, wordsOf } from "../src/tui/commands.js";
import { type Offer, answersOf, filterPalette, hintsOf, offerOf, paletteItems } from "../src/tui/offer.js";
import { HOME_COMMANDS } from "../src/tui/table.js";

const known = [["typescript", "TypeScript"], ["javascript", "JavaScript"], ["go", "Go"], ["rust", "Rust"], ["python", "Python"], ["csharp", "C#"], ["cpp", "C++"], ["c", "C"], ["kotlin", "Kotlin"]].map(([id, name]) => ({ id: id!, name: name! }));
const facts: Facts = {
  holds: "TypeScript package, 42 files",
  languages: [{ id: "typescript", name: "TypeScript" }],
  ports: [{ folder: "port", language: "Go" }],
  configs: ["port/rewa.http.json", "rewa.app.json", "rewa.web.shop.json"],
  pairs: ["typescript->go", "typescript->rust", "python->go", "javascript->typescript"],
  known,
  ready: ["go", "typescript"],
};
const command = (name: string): HomeCommand => HOME_COMMANDS.find((c) => c.name === name)!;

describe("words", () => {
  it.each<[string, string[]]>([
    ["  gate  --port-dir go ", ["gate", "--port-dir", "go"]],
    ['gate --port-dir "my port" x', ["gate", "--port-dir", "my port", "x"]],
    ["--pair 'typescript->go'", ["--pair", "typescript->go"]],
    ["C:\\code\\my-port", ["C:\\code\\my-port"]],
    ['a"b c"d', ["ab cd"]],
    ['--port-dir "half', ["--port-dir", "half"]],
    ["", []],
  ])("of %j", (line, words) => {
    expect(wordsOf(line)).toEqual(words);
  });

  it("make a line that reads back the same", () => {
    for (const words of [["gate", "--port-dir", "my port"], ['a "big" port', "it's"], ["--pair", "typescript->go"], ["C:\\a b\\c"], ["đường dẫn"]]) expect(wordsOf(lineOf(words))).toEqual(words);
    expect(lineOf(["gate", "--port-dir=go"])).toBe("gate --port-dir=go");
  });
});

describe("a command and its values", () => {
  it("asks one after the other, and not for what was given", () => {
    const gate = command("gate");
    expect(nextAsk(gate, [])!.flag).toBe("port-dir");
    const words = answered([], nextAsk(gate, [])!, "port");
    expect(words).toEqual(["--port-dir", "port"]);
    expect(nextAsk(gate, words)!.flag).toBe("approve");
    expect(answered(words, nextAsk(gate, words)!, "yes")).toEqual(["--port-dir", "port", "--approve"]);
    expect(nextAsk(gate, ["--port-dir=port", "--approve"])).toBeUndefined();
    expect(nextAsk(gate, ["--help"])).toBeUndefined();
  });

  it("asks for the second word, and for a file only where one is needed", () => {
    const app = command("app");
    const first = nextAsk(app, [])!;
    expect(first.flag).toBeUndefined();
    expect(answered([], first, "record")).toEqual(["record"]);
    expect(nextAsk(app, ["record"])!.flag).toBe("config");
    expect(nextAsk(app, ["record", "--config", "x.json"])).toBeUndefined();
    expect(nextAsk(app, ["verify", "--receipt", "x"])).toBeUndefined();
    expect(argvOf(app, ["record", "--config", "x.json"])).toEqual(["app", "record", "--config", "x.json"]);
  });

  it("knows what a short name stands for", () => {
    expect(argvOf(command("rewrite"), ["--to", "go"])).toEqual(["rewrite", "start", "--to", "go"]);
    expect(argvOf(command("rewrite"), ["next"])).toEqual(["rewrite", "next"]);
    expect(nextAsk(command("rewrite"), [])!.flag).toBe("to");
    expect(nextAsk(command("rewrite"), ["next"])).toBeUndefined();
    expect(argvOf(command("status"), [])).toEqual(["rewrite", "status"]);
    expect(argvOf(command("status"), ["--json"])).toEqual(["rewrite", "status", "--json"]);
    expect(argvOf(command("doctor"), ["--for", "hooks"])).toEqual(["doctor", "--for", "hooks"]);
  });

  it("offers what is in this folder, ready languages first", () => {
    const labels = (name: string, words: string[] = []): string[] => nextAsk(command(name), words)!.choices(facts).map((c) => c.label);
    expect(labels("rewrite", [])).toEqual(["Go", "Rust"]);
    expect(nextAsk(command("rewrite"), [])!.choices(facts).map((c) => c.help)).toEqual(["ready here", "its tools are not here yet, see /doctor"]);
    expect(labels("plan")).toEqual(["Go", "Rust"]);
    expect(nextAsk(command("plan"), [])!.choices(facts).map((c) => c.value)).toEqual(["typescript->go", "typescript->rust"]);
    expect(labels("gate")).toEqual(["port"]);
    expect(labels("app", ["record"])).toEqual(["rewa.app.json"]);
    expect(labels("http", ["check"])).toEqual(["port/rewa.http.json"]);
    expect(labels("web", ["check"])).toEqual(["rewa.web.shop.json"]);
    expect(labels("measure")).toEqual(["port/rewa.http.json", "rewa.app.json"]);
  });

  it("offers every pair in a folder without a language of its own", () => {
    const choices = nextAsk(command("plan"), [])!.choices({ ...facts, languages: [] });
    expect(choices.map((c) => c.label)).toEqual(["Go from TypeScript", "Go from Python", "TypeScript from JavaScript", "Rust from TypeScript"]);
  });

  it("has a name, a help text and a way to run for each entry", () => {
    expect(HOME_COMMANDS.map((c) => c.name)).toEqual(["rewrite", "plan", "gate", "app", "http", "web", "measure", "status", "doctor", "pairs", "setup", "demo"]);
    for (const c of HOME_COMMANDS) {
      expect(c.name).toMatch(/^[a-z]+$/);
      expect(c.help.length).toBeLessThan(62);
      expect(argvOf(c, []).length).toBeGreaterThan(0);
    }
  });
});

describe("the commands of REWA itself", () => {
  // The screen fills in names and flags that other files define: a change there has to show up here.
  const table = [...REWA_COMMANDS, ...REWRITE_COMMANDS, ...HTTP_COMMANDS, measureCommand, demoCommand, doctorCommand, setupCommand];
  const folder = mkdtempSync(join(tmpdir(), "rewa-tui-"));
  for (const file of facts.configs!.map((f) => join(folder, f))) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, "{}");
  }
  afterAll(() => rmSync(folder, { recursive: true, force: true }));

  /** Every line that the answers to the questions of a command can make. */
  const lines = (c: HomeCommand, words: readonly string[] = []): string[][] => {
    const ask = nextAsk(c, words);
    return ask === undefined ? [argvOf(c, words)] : ask.choices(facts).flatMap((choice) => lines(c, answered(words, ask, choice.value)));
  };

  it.each(HOME_COMMANDS.map((c) => [c.name, c] as const))("take every line that /%s makes", (_, c) => {
    const all = lines(c);
    expect(all.length).toBeGreaterThan(0);
    for (const argv of all) {
      const found = findCommand(table, argv);
      expect(found, argv.join(" ")).toBeDefined();
      expect(parseFlags(found!.spec, found!.rest, folder), argv.join(" ")).toMatchObject({ ok: true });
    }
  });

  it("knows every command of the CLI by its first word", () => {
    const names = [...REWA_COMMANDS, demoCommand, doctorCommand, setupCommand, hookCommand, repoCommand].map((c) => c.name.split(" ")[0]!);
    expect([...new Set(CLI_NAMES)].sort()).toEqual([...new Set([...names, "mcp"])].sort());
  });
});

describe("a name", () => {
  it("is found by its start, a part of it, or its letters in order", () => {
    expect(matchOf("ga", "gate")).toEqual({ hits: [0, 1], rank: 1 });
    expect(matchOf("GATE", "gate")!.rank).toBe(0);
    expect(matchOf("tor", "doctor")!.rank).toBe(2);
    expect(matchOf("rwt", "rewrite")!.hits).toEqual([0, 2, 5]);
    expect(matchOf("etag", "gate")).toBeUndefined();
    expect(matchOf("", "gate")!.hits).toEqual([]);
  });

  it("comes in the order of how well it fits", () => {
    const find = (typed: string): string[] => matching(typed, HOME_COMMANDS, (c) => c.name).map((m) => m.item.name);
    expect(find("p")).toEqual(["plan", "pairs", "app", "http", "setup"]);
    expect(find("app")).toEqual(["app"]);
    expect(find("")).toHaveLength(HOME_COMMANDS.length);
    expect(find("re")).toEqual(["rewrite", "measure"]);
  });

  it("with a mistake in it leads to the right one", () => {
    expect(meant("gaet", HOME_COMMANDS)!.name).toBe("gate");
    expect(meant("rewirte", HOME_COMMANDS)!.name).toBe("rewrite");
    expect(meant("measrue", HOME_COMMANDS)!.name).toBe("measure");
    expect(meant("qqqqqq", HOME_COMMANDS)).toBeUndefined();
  });
});

describe("plain words", () => {
  const wish = (text: string, own = "typescript"): string | undefined => {
    const w = wishOf(text, known, own);
    return w === undefined ? undefined : `${w.command}${w.command === "rewrite" && w.to !== undefined ? ` ${w.to.id}` : ""}`;
  };

  it.each<[string, string | undefined]>([
    ["rewrite this in rust", "rewrite rust"],
    ["Rewrite this project in Go.", "rewrite go"],
    ["please rewrite it to C#", "rewrite csharp"],
    ["port this to c++", "rewrite cpp"],
    ["convert to golang", "rewrite go"],
    ["rewrite from python to rust", "rewrite rust"],
    ["translate this TypeScript code to Python", "rewrite python"],
    ["use rust", "rewrite rust"],
    ["Rust", "rewrite rust"],
    ["I want this in py", "rewrite python"],
    ["rewrite this in C", "rewrite c"],
    ["viết lại dự án này bằng Rust", "rewrite rust"],
    ["viết lại dự án này bằng Rust".normalize("NFD"), "rewrite rust"],
    ["chuyển sang Go", "rewrite go"],
    ["rewrite this", "rewrite"],
    ["check my port", "gate"],
    ["compare the port with the original", "gate"],
    ["check the go port", "gate"],
    ["kiểm tra bản port", "gate"],
    // No wish: everyday words, a letter, nothing.
    ["go away", undefined],
    ["let us go", undefined],
    ["what is this?", undefined],
    ["hello", undefined],
    ["c", undefined],
    ["", undefined],
  ])("%j", (text, expected) => {
    expect(wish(text)).toBe(expected);
  });

  it("does not take the language of the folder for the wish", () => {
    expect(wish("rewrite this typescript project")).toBe("rewrite");
    expect(wish("rewrite this in typescript", "python")).toBe("rewrite typescript");
  });
});

describe("what the input line offers", () => {
  const offer = (text: string, f: Facts = facts): Offer => offerOf(text, HOME_COMMANDS, f);
  const names = (o: Offer): string[] => o.items.map((i) => i.name);

  it("shows all commands before anything is typed, and none is chosen", () => {
    expect(names(offer(""))).toHaveLength(HOME_COMMANDS.length + 6);
    expect(offer("").ready).toBe(false);
    expect(names(offer("  ")).at(-1)).toBe("/exit");
  });

  it.each<[string, string[], string | undefined]>([
    ["/", ["/rewrite", "/plan", "/status", "/gate", "/measure", "/doctor", "/pairs", "/demo", "/app", "/http", "/web", "/setup", "/help", "/config", "/theme", "/version", "/clear", "/exit"], undefined],
    ["/ga", ["/gate"], undefined],
    ["/GATE", ["/gate"], undefined],
    ["/ gate", ["/gate"], undefined],
    ["/gate --port-dir x", ["/gate"], undefined],
    // Names from other programs, and the help of one command.
    ["/quit", ["/exit"], undefined],
    ["/q", ["/exit"], undefined],
    ["quit", ["/exit"], undefined],
    ["?", ["/help"], undefined],
    ["/?", ["/help"], undefined],
    ["cls", ["/clear"], undefined],
    ["/help gate", ["/gate --help"], undefined],
    ["/help me", ["/help"], undefined],
    ["/help config", ["/config --help"], undefined],
    ["/help review", ["rewa review --help"], undefined],
    ["/help gaet", ["/help"], undefined],
    ["/config", ["/config"], undefined],
    ["/config set theme light", ["/config set"], undefined],
    ["/theme", ["/theme"], undefined],
    ["/theme light", ["/theme light"], undefined],
    ["/version", ["/version"], undefined],
    ["/review", ["rewa review"], undefined],
    ["/review --json", ["rewa review --json"], undefined],
    ["/gaet --port-dir x", [], "/gate --port-dir x"],
    ["gaet", [], "/gate"],
    ["revie", [], "rewa review"],
    ["/qqqqqq", [], undefined],
    ["gate --port-dir x", ["/gate"], undefined],
    ["doctor", ["/doctor"], undefined],
    ["do", ["/doctor"], undefined],
    ["Re", ["/rewrite"], undefined],
    ["d", [], undefined],
    ["do it", [], undefined],
    // The row names what runs: `rewrite next` is another command than `rewrite`.
    ["app record", ["/app record"], undefined],
    ["/rewrite next --count 2", ["/rewrite next"], undefined],
    ["rewa rewrite next", ["/rewrite next"], undefined],
    ["rewa guard --base main", ["rewa guard --base main"], undefined],
    ["npx rewa doctor", ["/doctor"], undefined],
    ["rewa", ["/rewrite", "/plan", "/status", "/gate", "/measure", "/doctor", "/pairs", "/demo", "/app", "/http", "/web", "/setup", "/help", "/config", "/theme", "/version", "/clear", "/exit"], undefined],
    ["rewrite this in rust", ["/rewrite --to rust"], undefined],
    ["check the port", ["/gate"], undefined],
    ["how are you", [], undefined],
  ])("%j", (text, expected, instead) => {
    const o = offer(text);
    expect(names(o)).toEqual(expected);
    expect(o.instead).toBe(instead);
    if (expected.length === 0) expect(o.empty).toMatch(/\.|\?/);
  });

  it("gives an example in a language that this folder does not have", () => {
    expect(offer("how are you").empty).toContain('"rewrite this in Rust"');
    expect(offer("how are you", { ...facts, languages: [{ id: "rust", name: "Rust" }] }).empty).toContain('"rewrite this in Go"');
  });

  it("hints at what comes next in this folder", () => {
    const hint = (f: Facts): string => hintsOf(f)[0]!;
    expect(hint({})).toBe('Try "rewrite this in Rust", or type / for a command');
    expect(hint({ ...facts, ports: [] })).toBe('Try "rewrite this in Rust", or type / for a command');
    expect(hint(facts)).toBe("Type /gate to check port, or / for a command");
    expect(hint({ ...facts, ports: [{ folder: "engine", language: "Rust", maybe: true }] })).toContain("rewrite this in Rust");
    expect(hint({ ...facts, open: "Go" })).toBe("Type /status for the rewrite in Go, or / for a command");
    // A narrow line still says what comes next, and only the narrowest one just how to see the commands.
    expect(hintsOf({ ...facts, open: "Go" }).slice(1)).toEqual(["Type /status for the rewrite in Go", "Type / for a command", "Type /"]);
    // Each hint names a command that is there.
    for (const f of [facts, { ...facts, open: "Go" }]) expect(names(offer(/\/\w+/.exec(hint(f))![0], f))).toHaveLength(1);
  });

  it("passes on every word behind a command", () => {
    expect(offer('/gate --port-dir "my port" --json').items[0]!.take).toEqual({ does: "command", command: command("gate"), words: ["--port-dir", "my port", "--json"] });
    expect(offer("rewa guard --base main").items[0]!.take).toEqual({ does: "words", words: ["guard", "--base", "main"] });
    expect(offer("rewa --version").items[0]!.take).toEqual({ does: "words", words: ["--version"] });
    expect(offer("/config set theme light").items[0]!.take).toEqual({ does: "own", name: "config", words: ["set", "theme", "light"] });
    expect(offer("/help config").items[0]!.take).toEqual({ does: "own", name: "config", words: ["--help"] });
    expect(offer("/help review").items[0]!.take).toEqual({ does: "words", words: ["review", "--help"] });
    expect(offer("/review").items[0]!.take).toEqual({ does: "words", words: ["review"] });
    expect(offer("/theme light").items[0]!.take).toEqual({ does: "own", name: "theme", words: ["light"] });
  });

  it("says that rewa --help lists every command for a wrong slash command or word", () => {
    expect(offer("/gaet").empty).toBe("There is no /gaet. Did you mean /gate? rewa --help lists every command.");
    expect(offer("/zzzzzz").empty).toBe("There is no /zzzzzz. rewa --help lists every command.");
    expect(offer("gaet").empty).toBe("There is no gaet. Did you mean /gate? rewa --help lists every command.");
    expect(offer("revie").empty).toContain("Did you mean rewa review?");
  });

  it("does not know languages before the facts are here, and says nothing wrong", () => {
    expect(offer("rewrite this in rust", {}).items[0]!.take).toEqual({ does: "command", command: command("rewrite"), words: [] });
  });

  it("offers an own text only where one is allowed", () => {
    const folder = nextAsk(command("gate"), [])!;
    expect(names(answersOf(folder, "", facts, []))).toEqual(["port"]);
    expect(names(answersOf(folder, "../other", facts, []))).toEqual(["../other"]);
    expect(names(answersOf(folder, "por", facts, []))).toEqual(["port", "por"]);
    expect(names(answersOf(folder, "port", facts, []))).toEqual(["port"]);
    const language = nextAsk(command("rewrite"), [])!;
    expect(names(answersOf(language, "ru", facts, []))).toEqual(["Rust"]);
    expect(answersOf(language, "cobol", facts, [])).toMatchObject({ items: [], empty: "Nothing in this list has this name." });
    // The facts never came: the command itself judges the text.
    expect(names(answersOf(language, "rust", { over: true }, []))).toEqual(["rust"]);
  });

  it.each<[string, string, string]>([
    ["rewrite", "golang", "go"],
    ["rewrite", "C++", "cpp"],
    ["rewrite", "cpp", "cpp"],
    ["rewrite", "csharp", "csharp"],
    ["rewrite", "cs", "csharp"],
    ["rewrite", "c", "c"],
    ["plan", "golang", "typescript->go"],
    ["plan", "typescript->rust", "typescript->rust"],
  ])("knows for /%s what %j means", (name, typed, value) => {
    const some = { ...facts, pairs: [...facts.pairs!, "typescript->cpp", "typescript->csharp", "typescript->c"] };
    expect(answersOf(nextAsk(command(name), [])!, typed, some, []).items[0]!.take).toEqual({ does: "answer", value });
  });

  it("groups the slash menu, shows aliases and the argument hint of the first ask", () => {
    const all = offer("/");
    expect(all.items.every((i) => i.group !== undefined)).toBe(true);
    expect([...new Set(all.items.map((i) => i.group))]).toEqual(["Rewrite", "Verify", "Programs and servers", "Setup", "Settings"]);
    const gate = all.items.find((i) => i.name === "/gate")!;
    expect(gate.alias).toBe("(/g)");
    expect(gate.hint).toBe("--port-dir <folder>");
    expect(all.items.find((i) => i.name === "/rewrite")!.hint).toBe("--to <language>");
    expect(all.items.find((i) => i.name === "/app")!.hint).toBe("<record|replay>");
    // A unique prefix resolves to the one command.
    expect(names(offer("/ga"))).toEqual(["/gate"]);
    expect(offer("/ga").items[0]!.take).toEqual({ does: "command", command: command("gate"), words: [] });
    // An alias resolves too.
    expect(names(offer("/rw"))).toEqual(["/rewrite"]);
  });

  it("offers the subcommands and then the flags after a command name", () => {
    const rewrite = offer("/rewrite ");
    expect(names(rewrite)).toEqual([
      "/rewrite next", "/rewrite brief", "/rewrite check", "/rewrite note", "/rewrite block",
      "/rewrite --to", "/rewrite --help",
    ]);
    expect(rewrite.ready).toBe(false);
    expect(rewrite.run).toBeDefined();
    expect(rewrite.items.find((i) => i.name === "/rewrite --to")!.take).toEqual({ does: "fill", text: "/rewrite --to " });
    expect(rewrite.items.find((i) => i.name === "/rewrite next")!.take).toEqual({ does: "command", command: command("rewrite"), words: ["next"] });
    const gate = offer("/gate ");
    expect(names(gate)).toEqual(["/gate --port-dir", "/gate --approve", "/gate --help"]);
    expect(gate.items.find((i) => i.name === "/gate --port-dir")!.hint).toBe("<folder>");
    expect(gate.items.find((i) => i.name === "/gate --approve")!.take).toEqual({ does: "command", command: command("gate"), words: ["--approve"] });
    // After a subcommand come its flags.
    expect(names(offer("/rewrite next "))).toEqual(["/rewrite next --to", "/rewrite next --help"]);
    // A flag that waits for its value offers nothing more yet.
    expect(names(offer("/gate --port-dir "))).toEqual(["/gate"]);
    // Own commands have subcommands too.
    expect(names(offer("/config "))).toEqual(["/config list", "/config get", "/config set", "/config unset", "/config path", "/config --scope", "/config --help"]);
  });

  it("runs every CLI-only command from a slash and refuses unknown ones with the nearest name", () => {
    for (const name of ["review", "verify", "init"]) {
      expect(offer(`/${name}`).items[0]!.take).toEqual({ does: "words", words: [name] });
      expect(offer(`/${name} --json`).items[0]!.take).toEqual({ does: "words", words: [name, "--json"] });
    }
    expect(offer("/verfy").empty).toBe("There is no /verfy. Did you mean rewa verify? rewa --help lists every command.");
    expect(offer("/zzzzzz").empty).toBe("There is no /zzzzzz. rewa --help lists every command.");
  });

  it("lists every command, setting key and theme in the palette, each with what it does", () => {
    const items = paletteItems(HOME_COMMANDS);
    for (const c of HOME_COMMANDS) expect(items.some((i) => i.name === `/${c.name}` && i.kind === "command" && (i.help ?? "") !== "")).toBe(true);
    for (const key of ["theme", "color", "motion", "ascii", "footer", "footer.items", "editor"]) {
      const item = items.find((i) => i.name === key)!;
      expect(item.kind).toBe("setting");
      expect(item.fill).toBe(`/config set ${key} `);
      expect(item.help).toBeTruthy();
    }
    for (const theme of ["auto", "dark", "light", "ansi", "plain"]) {
      const item = items.find((i) => i.name === `theme: ${theme}`)!;
      expect(item.kind).toBe("theme");
      expect(item.fill).toBe(`/theme ${theme}`);
      expect(item.help).toBeTruthy();
    }
    expect(filterPalette("dark", items).map((i) => i.name)).toContain("theme: dark");
    expect(filterPalette("footer.items", items)[0]!.name).toBe("footer.items");
    expect(filterPalette("doctor", items)[0]!.name).toBe("/doctor");
    expect(filterPalette("zzzzzz", items)).toEqual([]);
  });

  it("says why a question has no choices", () => {
    const folder = nextAsk(command("gate"), [])!;
    expect(answersOf(folder, "", {}, []).empty).toBe("Looking at this folder");
    // Not that the name is wrong: nobody knows yet.
    expect(answersOf(nextAsk(command("rewrite"), [])!, "go", {}, []).empty).toBe("Looking at this folder");
    expect(answersOf(folder, "", { ...facts, ports: [] }, []).empty).toBe("No folder here looks like a port. Type a folder.");
    expect(answersOf(nextAsk(command("app"), ["record"])!, "", { ...facts, configs: [] }, []).empty).toBe("There is no rewa.app.json here yet. Type a file.");
  });
});

describe("a prefix with arguments", () => {
  it("resolves a unique prefix before its flags too", () => {
    expect(offerOf("/ga --port-dir go-port", HOME_COMMANDS, facts).items.map((i) => i.name)).toEqual(["/gate"]);
    expect(offerOf("/ga --port-dir go-port", HOME_COMMANDS, facts).items[0]!.take).toEqual({
      does: "command",
      command: command("gate"),
      words: ["--port-dir", "go-port"],
    });
  });
});
