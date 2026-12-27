#!/usr/bin/env node
import { report } from "./report/report.js";

const [symbol = "$", ...lines] = process.argv.slice(2);
try {
  console.log(report(lines, symbol));
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
}
