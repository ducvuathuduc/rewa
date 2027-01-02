// The starter commands of the start screen, in REWA's own words. Choosing one
// fills the input line with its command; nothing runs until Enter is pressed
// again. A pipe prints the same starters as commands of the shell.

export interface Starter {
  /** What the person wants to do, in plain words. */
  name: string;
  /** The command that the home screen's input line gets. */
  command: string;
  /** The same starter as a command of the shell. */
  cli: string;
}

export const STARTERS: readonly Starter[] = [
  { name: "rewrite this in another language", command: "/rewrite", cli: "rewa rewrite start --to <language>" },
  { name: "check a port against the original", command: "/gate", cli: "rewa gate --port-dir <port> --approve" },
  { name: "see what tools are ready here", command: "/doctor", cli: "rewa doctor" },
  { name: "see what REWA sees in this folder", command: "/inspect", cli: "rewa inspect" },
  { name: "see how far the rewrite is", command: "/status", cli: "rewa rewrite status" },
];

/** What REWA does, one sentence; the shorter ones fit narrow screens. */
export const TAGLINES = [
  "Rewrite software in another language and check that it behaves the same.",
  "Rewrite in another language and compare.",
  "Rewrite and compare.",
] as const;
