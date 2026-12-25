// Wrong port: moves the file but prints another message.
import { renameSync } from "node:fs";
const [src, dst] = process.argv.slice(2);
if (!src || !dst) { console.error("usage: mvtool <src> <dst>"); process.exit(2); }
renameSync(src, dst);
console.log("renamed " + src + " to " + dst);
