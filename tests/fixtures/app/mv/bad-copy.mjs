// Wrong port: copies instead of moving, so the source file stays.
import { copyFileSync } from "node:fs";
const [src, dst] = process.argv.slice(2);
if (!src || !dst) { console.error("usage: mvtool <src> <dst>"); process.exit(2); }
copyFileSync(src, dst);
console.log("moved " + src + " -> " + dst);
