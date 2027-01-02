// The words REWA uses for work in progress. Every running state is named after
// the local action in plain words, and every label that reaches a screen maps
// to one of these. REWA works on this computer, so no step is named after a
// model or a thought.

import { clean } from "./text.js";

export const STEP_WORDS = [
  // The state of a command.
  "Looking at the folder",
  "Planning the rewrite",
  "Writing the brief",
  "Recording the original",
  "Comparing the port",
  "Checking the receipt",
  "Measuring",
  "Planting small mistakes",
  "Writing files",
  // The real steps within those states.
  "Checking the compilers",
  "Reading the project",
  "Reading the original",
  "Listing public functions",
  "Grouping packages",
  "Writing the plan",
  "Reading the declarations",
  "Building the original",
  "Starting the original",
  "Running each case twice",
  "Keeping stable answers",
  "Asking the original",
  "Building the port",
  "Starting the port",
  "Running both sides",
  "Asking the port",
  "Asking both sides",
  "Comparing the answers",
  "Comparing the finished program",
  "Measuring time",
  "Measuring memory",
  "Checking the answer",
  "Checking the files",
  "Checking the log",
  "Running the check again",
  "Planting a mistake",
  "Checking the result",
  "Watching the requests",
  "Running the command",
] as const;

export type StepWord = (typeof STEP_WORDS)[number];

export interface Worded {
  /** A word of the local action vocabulary. */
  word: StepWord;
  /** What stands beside the word: a count, a name or a reason. */
  detail?: string;
}

const known = new Set<string>(STEP_WORDS);
const longestFirst = [...STEP_WORDS].sort((a, b) => b.length - a.length);

export const isStepWord = (text: string): text is StepWord => known.has(text);

/** Text without colours or control signs, without a trailing "...". */
const bare = (label: string): string => clean(label).replace(/\s*(?:\.{3}|…)\s*$/u, "").trim();

/** `text` begins with `word` and the word ends there. */
function starts(text: string, word: string): boolean {
  if (text.length < word.length || text.slice(0, word.length).toLowerCase() !== word.toLowerCase()) return false;
  return text.length === word.length || !/[\p{L}\p{N}]/u.test(text[word.length]!);
}

/** What follows `prefix`, without the punctuation that joins it. */
function tail(text: string, prefix: string): string | undefined {
  const rest = text.slice(prefix.length).replace(/^[\s:,;-]+/, "").trim();
  return rest === "" ? undefined : rest;
}

/** Keeps the word out of a detail that a caller wrote, so it never reaches a screen. */
const safe = (text: string): string => text.replace(/thinking/gi, "working");

/** The word and the detail of any label, old or new. */
export function stepOf(label: string): Worded {
  const text = bare(label);
  if (isStepWord(text)) return { word: text };
  // A label that begins with a word keeps the rest as its detail:
  // "Asking the original 13 requests, run 1 of 2".
  for (const word of longestFirst) {
    if (starts(text, word)) {
      const detail = tail(text, word);
      return detail === undefined ? { word } : { word, detail: safe(detail) };
    }
  }
  const lower = text.toLowerCase();
  const map = (word: StepWord, detail?: string): Worded => (detail === undefined || detail === "" ? { word } : { word, detail: safe(detail) });

  // Labels that are vague or that name the same step in other words.
  if (lower === "comparing") return { word: "Comparing the port" };
  if (lower === "running the original") return { word: "Recording the original" };
  if (lower === "thinking" || lower === "working" || lower === "working on it") return { word: "Running the command" };
  if (/^running the original,\s*then building/i.test(text)) return map("Comparing the port", "the original, then the port");
  if (/^running both\b/i.test(text)) return map("Running both sides", tail(text, "Running both"));
  if (/^asking both\b/i.test(text)) return map("Asking both sides", tail(text, "Asking both servers") ?? tail(text, "Asking both"));
  if (/^a difference:\s*asking the original/i.test(text)) return map("Asking the original", "a difference, asking once more");
  if (/^that may be chance:\s*asking the original/i.test(text)) return map("Asking the original", "that may be chance");
  if (/^the requests changed\b/i.test(text)) return map("Asking the original", "the requests changed");
  if (/^files next to the original changed\b/i.test(text)) return map("Asking the original", "files next to the original changed");
  if (/^first the check\b/i.test(text)) return map("Comparing the port", "first the check");
  if (/^looking at the files\b/i.test(text)) return map("Looking at the folder", tail(text, "Looking at the files") ?? "the files");
  if (/^looking for compilers\b/i.test(text)) return { word: "Checking the compilers" };
  if (/^other programs use most of the processors/i.test(text)) return map("Measuring", "waiting for a calmer moment");
  if (/^no finished record yet/i.test(text)) return map("Recording the original", "no finished record yet");
  if (/recording what is new/i.test(text)) return map("Recording the original", text);
  if (/^source build\b/i.test(text)) return map("Building the original", tail(text, "source build"));
  if (/^candidate build\b/i.test(text)) return map("Building the port", tail(text, "candidate build"));
  if (/^build\b/i.test(text)) return map("Building the port", tail(text, "build"));
  if (/^recorded again\b/i.test(text)) return map("Recording the original", text);
  if (/^candidate:/i.test(text)) return map("Comparing the port", text);
  if (/^contract has no obligations/i.test(text)) return map("Checking the receipt", text);
  if (/^invalid:/i.test(text)) return map("Checking the receipt", text);
  if (/^rerunning\b/i.test(text)) return map("Running the check again", text);
  if (/replaying\b/i.test(text)) return map("Comparing the port", text);
  if (/^unchanged candidate\b/i.test(text)) return map("Planting small mistakes", text);
  if (/expected\b.*observed\b/i.test(text)) return map("Planting small mistakes", text);
  if (/^(?:missed|caught|killed|survived)\b/i.test(text)) return map("Planting small mistakes", text);
  if (/^(?:get|post|put|patch|delete|head|options)\s+\//i.test(text)) return map("Watching the requests", text);
  if (/^new difference\b|^the comparison stopped\b/i.test(text)) return map("Comparing the port", text);
  if (/^the cases disturb each other/i.test(text)) return map("Recording the original", text);
  if (/^refused:/i.test(text)) return map("Recording the original", text);
  if (/^finding the functions\b/i.test(text)) return map("Listing public functions", tail(text, "Finding the functions"));
  if (/^looking for functions\b/i.test(text)) return map("Listing public functions", "looking for what the plan lacks");
  if (/^building\b/i.test(text)) return map("Building the port", tail(text, "Building"));
  if (/^comparing\b/i.test(text)) return map("Comparing the port", tail(text, "Comparing"));
  if (/^asking the original\b/i.test(text)) return map("Asking the original", tail(text, "Asking the original"));
  if (/^asking the port\b/i.test(text)) return map("Asking the port", tail(text, "Asking the port"));
  if (/: unstable\b|: refused\b|: recorded\b/i.test(text)) return map("Recording the original", text);
  if (/: passed\b|: failed\b|: differs\b|: incomplete\b|: error\b/i.test(text)) return map("Comparing the port", text);
  if (/^measuring\b/i.test(text)) return map("Measuring", tail(text, "Measuring"));
  // Unknown text is still named after the work; the text itself stands beside the word.
  return map("Running the command", text === "" ? undefined : text);
}

/** The name a step shows: the label itself when it begins with a word, else the word. */
export function stepLabel(label: string): string {
  const text = bare(label);
  const { word } = stepOf(label);
  return safe(starts(text, word) ? text : word);
}
