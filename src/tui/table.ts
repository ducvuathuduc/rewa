// The commands of the home screen, in the order the list shows them. The entry
// of the CLI may pass another table.

import type { Ask, Choice, Facts, HomeCommand } from "./commands.js";

const nameOf = (facts: Facts, id: string): string => facts.known?.find((l) => l.id === id)?.name ?? id;

/** What the home screen says about the tools of a language. */
const readiness = (facts: Facts, id: string): { help?: string } =>
  facts.ready === undefined ? {} : { help: facts.ready.includes(id) ? "ready here" : "its tools are not here yet, see /doctor" };

/** Languages whose tools are here come first. */
const readyFirst = <T extends { id: string }>(facts: Facts, items: readonly T[]): T[] =>
  [...items].sort((a, b) => Number(facts.ready?.includes(b.id) ?? false) - Number(facts.ready?.includes(a.id) ?? false));

const languages = (facts: Facts): Choice[] => {
  const own = facts.languages?.[0]?.id;
  const targets = new Set(facts.pairs?.map((p) => p.split("->")[1]));
  return readyFirst(facts, (facts.known ?? []).filter((l) => l.id !== own && targets.has(l.id))).map((l) => ({ value: l.id, label: l.name, ...readiness(facts, l.id) }));
};

/** The language pairs that start at a language of this folder, or all of them. */
const pairs = (facts: Facts): Choice[] => {
  const all = (facts.pairs ?? []).map((pair) => ({ pair, from: pair.split("->")[0]!, id: pair.split("->")[1]! }));
  const here = (facts.languages ?? []).map((l) => l.id).filter((id) => all.some((p) => p.from === id));
  const sorted = here.flatMap((id) => readyFirst(facts, all.filter((p) => p.from === id)));
  return (here.length > 0 ? sorted : readyFirst(facts, all)).map(({ pair, from, id }) => ({
    value: pair,
    label: from === here[0] ? nameOf(facts, id) : `${nameOf(facts, id)} from ${nameOf(facts, from)}`,
    ...readiness(facts, id),
  }));
};

const configs = (kind: string): Pick<Ask, "flag" | "question" | "choices" | "other" | "none"> => ({
  flag: "config",
  question: "Which configuration?",
  choices: (facts) => (facts.configs ?? []).filter((f) => new RegExp(`(?:^|/)rewa\\.(?:${kind})\\.`).test(f)).map((f) => ({ value: f, label: f })),
  other: "a file",
  none: `There is no rewa.${kind.split("|")[0]}.json here yet.`,
});

export const HOME_COMMANDS: readonly HomeCommand[] = [
  {
    name: "rewrite",
    help: "rewrite this project in another language, package by package",
    argv: ["rewrite", "start"],
    asks: [{ flag: "to", question: "Which language should it become?", choices: languages, after: ["start"] }],
    group: "Rewrite",
    aliases: ["rw"],
    subcommands: [
      { name: "next", help: "rewrite the next package" },
      { name: "brief", help: "show the plan in short" },
      { name: "check", help: "check the port against the original" },
      { name: "note", help: "add a note to the plan" },
      { name: "block", help: "leave a package out of the rewrite" },
    ],
    flags: [
      { name: "--to", value: "language", help: "the language to rewrite in" },
      { name: "--help", help: "everything this command can do" },
    ],
  },
  {
    name: "plan",
    help: "list what the port needs, before you write it",
    asks: [{ flag: "pair", question: "Which language is the port in?", choices: pairs }],
    group: "Rewrite",
    aliases: ["pl"],
    flags: [
      { name: "--pair", value: "pair", help: "the language pair of the port" },
      { name: "--help", help: "everything this command can do" },
    ],
  },
  {
    name: "gate",
    help: "compare every public function of a port with the original",
    asks: [
      {
        flag: "port-dir", question: "Where is the port?", other: "a folder", none: "No folder here looks like a port.",
        choices: (facts) => (facts.ports ?? []).map((p) => ({ value: p.folder, label: p.folder, help: p.language })),
      },
      {
        flag: "approve", question: "Run the code of both sides here?", confirm: true,
        choices: () => [{ value: "yes", label: "Yes", help: "the original and the port run on this computer" }, { value: "no", label: "No", help: "nothing runs" }],
      },
    ],
    group: "Verify",
    aliases: ["g"],
    flags: [
      { name: "--port-dir", value: "folder", help: "the folder of the port" },
      { name: "--approve", help: "allow the run on this computer" },
      { name: "--help", help: "everything this command can do" },
    ],
  },
  {
    name: "app",
    help: "compare a command-line program with its port",
    asks: [
      { question: "What now?", choices: () => [{ value: "record", label: "record", help: "run the original and keep what it does" }, { value: "replay", label: "replay", help: "run the port and compare" }] },
      { ...configs("app"), after: ["record", "replay", "drift"] },
    ],
    group: "Programs and servers",
    aliases: ["ap"],
    subcommands: [
      { name: "record", help: "run the original and keep what it does" },
      { name: "replay", help: "run the port and compare" },
      { name: "verify", help: "check a receipt of a run" },
      { name: "drift", help: "compare the recorded answers over time" },
    ],
    flags: [
      { name: "--config", value: "file", help: "the configuration of the program" },
      { name: "--help", help: "everything this command can do" },
    ],
  },
  {
    name: "http",
    help: "send the same requests to the original server and to its port",
    asks: [
      { question: "What now?", choices: () => [{ value: "record", label: "record", help: "run the original and keep its answers" }, { value: "check", label: "check", help: "run the port and compare" }] },
      { ...configs("http"), after: ["record", "check"] },
    ],
    group: "Programs and servers",
    aliases: ["ht"],
    subcommands: [
      { name: "record", help: "run the original and keep its answers" },
      { name: "check", help: "run the port and compare" },
    ],
    flags: [
      { name: "--config", value: "file", help: "the configuration of the server" },
      { name: "--help", help: "everything this command can do" },
    ],
  },
  {
    name: "web",
    help: "compare a web app with its port in a browser",
    asks: [
      { question: "What now?", choices: () => [{ value: "record", label: "record", help: "use the original in a browser and keep each page" }, { value: "check", label: "check", help: "use the port and compare" }] },
      { ...configs("web"), after: ["record", "check"] },
    ],
    group: "Programs and servers",
    aliases: ["wb"],
    subcommands: [
      { name: "record", help: "use the original in a browser and keep each page" },
      { name: "check", help: "use the port and compare" },
    ],
    flags: [
      { name: "--config", value: "file", help: "the configuration of the web app" },
      { name: "--help", help: "everything this command can do" },
    ],
  },
  {
    name: "measure",
    help: "time, memory and size of the port next to the original",
    asks: [configs("app|http")],
    group: "Verify",
    aliases: ["m"],
    flags: [
      { name: "--config", value: "file", help: "the configuration to measure" },
      { name: "--help", help: "everything this command can do" },
    ],
  },
  {
    name: "status",
    help: "how far the rewrite is",
    argv: ["rewrite", "status"],
    group: "Rewrite",
    aliases: ["st"],
    flags: [
      { name: "--json", help: "print one JSON document" },
      { name: "--help", help: "everything this command can do" },
    ],
  },
  // It names what is missing on nearly every computer. That is its answer, not a failure.
  {
    name: "doctor",
    help: "which compilers are ready here, and how to get the others",
    ends: { 3: ["good", "Done"] },
    group: "Verify",
    aliases: ["doc"],
    flags: [
      { name: "--for", value: "hooks", help: "check one part of the setup" },
      { name: "--json", help: "print one JSON document" },
      { name: "--help", help: "everything this command can do" },
    ],
  },
  {
    name: "pairs",
    help: "the languages REWA compares function by function",
    group: "Verify",
    aliases: ["pr"],
    flags: [{ name: "--help", help: "everything this command can do" }],
  },
  {
    name: "setup",
    help: "connect your coding agent",
    ends: { 1: ["bad", "It did not work, see above"] },
    group: "Setup",
    aliases: ["su"],
    flags: [{ name: "--help", help: "everything this command can do" }],
  },
  {
    name: "demo",
    help: "see REWA catch a mistake",
    group: "Verify",
    aliases: ["dm"],
    flags: [{ name: "--help", help: "everything this command can do" }],
  },
];
