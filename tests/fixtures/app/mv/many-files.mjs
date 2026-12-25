// Writes 300 files: more file effects than the default limit of 200.
import { mkdirSync, writeFileSync } from "node:fs";
mkdirSync("data/many", { recursive: true });
for (let i = 0; i < 300; i++) writeFileSync("data/many/" + i + ".txt", String(i));
console.log("wrote 300 files");
