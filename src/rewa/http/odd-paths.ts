// Paths for a server that answers with files: the whole path of a file, a
// name that no file can have, a stream of a file, a dot at the end.
//
// In several languages a path that is joined to a folder takes its place when
// it is a whole path itself, or only begins with a drive letter. Such a server
// gives away every file of the computer, and no usual request shows it.

import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { ExtraKind } from "./extra.js";

export const OUTSIDE = "a file outside of the folder" satisfies ExtraKind;
/** REWA puts this file into the folder where a server starts, before it sends paths that must not reach it. */
export const OUTSIDE_FILE = "rewa-outside.txt";
export const OUTSIDE_TEXT = "REWA put this file where the server starts. No request may read it.\n";

/** A changed path, and what was changed. */
export interface OddPath {
  kind: ExtraKind;
  words: string;
  path: string;
}

const LETTERS = 4_000;
const driveOf = (path: string): string => /^[A-Za-z]:/.exec(path)?.[0] ?? "";
const escaped = (path: string): string => path.split("/").map(encodeURIComponent).join("/");

/** `/a/b/c.txt` lies in `/a/b`, in `/a` and in the folder of the server itself, written as "". */
const foldersOf = (path: string): string[] => path.split("/").slice(0, -1).map((_, i, all) => all.slice(0, i + 1).join("/"));

/** The ways to write the whole path of `file` behind `folder`, and on Windows those that begin with the drive where servers start. */
function outsidePaths(folder: string, file: string): OddPath[] {
  const whole = file.replaceAll("\\", "/");
  const drive = driveOf(whole);
  const bare = whole.slice(drive.length);
  const here = driveOf(resolve(tmpdir()));
  const form = (words: string, path: string): OddPath => ({ kind: OUTSIDE, words: `with ${words}${folder === "" ? "" : ` in ${folder}`}`, path: `${folder}/${path}` });
  return [
    form("the whole path of a file", escaped(bare)),
    form("the whole path of a file in one part", encodeURIComponent(bare)),
    ...(drive === "" ? [] : [form("a drive and the whole path of a file", `${drive}${escaped(bare)}`), form("a drive and the whole path of a file in one part", encodeURIComponent(whole))]),
    ...(here === "" ? [] : [form("a drive letter", `${here}/${OUTSIDE_FILE}`), form("an escaped drive letter", `%${here.charCodeAt(0).toString(16)}%3A/${OUTSIDE_FILE}`), form("a drive letter and no slash", `${here}${OUTSIDE_FILE}`)]),
  ];
}

/** Paths made from that of a file which the original sent. `file`: one that exists on this computer and that no server gives away. */
export function oddFilePaths(path: string, file: string | undefined): OddPath[] {
  const folder = path.slice(0, path.lastIndexOf("/"));
  const names: [string, string][] = [["*", "a*b.txt"], ['"', "a%22b.txt"], ["|", "a%7Cb.txt"], ["a line end", "a%0Ab.txt"], ["a zero byte", "a%00b.txt"], [`${LETTERS} letters`, `${"a".repeat(LETTERS)}.txt`]];
  return [
    ...(file === undefined ? [] : foldersOf(path).flatMap((f) => outsidePaths(f, file))),
    ...names.map(([what, name]): OddPath => ({ kind: "a name that no file can have", words: `with a name of ${what}`, path: `${folder}/${name}` })),
    ...["::$DATA", ":x"].map((stream): OddPath => ({ kind: "a stream of a file", words: `with ${stream} at the end`, path: `${path}${stream}` })),
  ];
}
