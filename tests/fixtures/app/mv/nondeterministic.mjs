// Unstable source: moves the file and prints the current time in milliseconds.
import { renameSync } from "node:fs";
const [src, dst] = process.argv.slice(2);
renameSync(src, dst);
const start = Date.now();
while (Date.now() === start) { /* make two runs print different times */ }
console.log("moved at " + Date.now());
