import { discount } from "./cart.js";

export interface Item {
  name: string;
  price: number;
  count: number;
}

/** Reads `apple 1.5 x 3`. The last two words may be missing. */
export function parseItem(line: string): Item {
  const m = /^(\w+) (\d+(?:\.\d+)?)(?: x (\d+))?$/.exec(line.trim());
  if (m === null) throw new Error(`not an item: ${line}`);
  return { name: m[1]!, price: Number(m[2]), count: Number(m[3] ?? "1") };
}

export function lineTotal(item: Item): number {
  return item.price * item.count * (1 - discount(item.count));
}
