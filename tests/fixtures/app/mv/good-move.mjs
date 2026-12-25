// Correct port: copy the bytes, then remove the source file.
import { readFileSync, unlinkSync, writeFileSync } from "node:fs";
const [src, dst] = process.argv.slice(2);
if (!src || !dst) { console.error("usage: mvtool <src> <dst>"); process.exit(2); }
writeFileSync(dst, readFileSync(src));
unlinkSync(src);
console.log("moved " + src + " -> " + dst);
