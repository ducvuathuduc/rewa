import { cents } from "../money/round.js";
import { type Item, lineTotal } from "./item.js";

/** Ten or more of the same are cheaper. */
export function discount(count: number): number {
  return count >= 10 ? 0.1 : 0;
}

export function total(items: Item[]): number {
  return cents(items.reduce((sum, item) => sum + lineTotal(item), 0));
}

export function names(items: Item[]): string[] {
  return [...new Set(items.map((i) => i.name))].sort();
}
