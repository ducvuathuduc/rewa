// Correct port: copy the file or the folder, then remove the source.
import { cpSync, rmSync } from "node:fs";
const [src, dst] = process.argv.slice(2);
if (!src || !dst) { console.error("usage: mvtool <src> <dst>"); process.exit(2); }
cpSync(src, dst, { recursive: true });
rmSync(src, { recursive: true });
console.log("moved " + src + " -> " + dst);
