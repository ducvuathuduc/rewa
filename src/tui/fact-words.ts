// What REWA sees in this folder, as plain lines. The home screen styles them
// and the plain start screen prints them as they are, so both say the same.

import type { Facts } from "./commands.js";

/** "Languages: TypeScript, Go, Rust" */
export function languagesText(facts: Facts): string {
  const names = facts.languages?.map((l) => l.name) ?? [];
  return names.length === 0 ? "" : `Languages: ${names.join(", ")}`;
}

/** "Port: go-port (Go) · likely: engine (Rust)". `dot` is the sign between two parts: "-" where the terminal has no others. */
export function portsText(facts: Facts, dot = "·"): string {
  const all = facts.ports ?? [];
  const label = (p: { folder: string; language: string }): string => `${p.folder} (${p.language})`;
  const sure = all.filter((p) => !p.maybe);
  const likely = all.filter((p) => p.maybe);
  const parts: string[] = [];
  if (sure.length > 0) parts.push(`${sure.length === 1 ? "Port" : "Ports"}: ${sure.map(label).join(", ")}`);
  if (likely.length > 0) parts.push(`${sure.length > 0 ? "likely" : "Likely port"}: ${likely.map(label).join(", ")}`);
  return parts.join(` ${dot} `);
}

/** "Config: rewa.app.json" */
export function configsText(facts: Facts): string {
  const files = facts.configs ?? [];
  return files.length === 0 ? "" : `${files.length === 1 ? "Config" : "Configs"}: ${files.join(", ")}`;
}

/** "A rewrite in Rust is open: /status" */
export function openText(facts: Facts): string {
  return facts.open === undefined ? "" : `A rewrite in ${facts.open} is open: /status`;
}

/** The facts that are known, as plain lines, in the order the start screen shows them. */
export function factsText(facts: Facts): string[] {
  return [facts.holds ?? "", languagesText(facts), portsText(facts), configsText(facts), openText(facts)].filter((line) => line !== "");
}
