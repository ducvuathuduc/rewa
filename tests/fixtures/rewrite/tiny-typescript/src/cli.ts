import { label, total } from "./cart/sum.js";

// The types of Node are not installed here.
declare const process: { argv: string[] };
console.log(label(total(process.argv.slice(2).map(Number))));
