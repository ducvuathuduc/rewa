import { total } from "../cart/cart.js";
import { lineTotal, parseItem } from "../cart/item.js";
import { money } from "../money/round.js";
import { EMPTY, TOTAL, WIDTH } from "../names/labels.js";

export function report(lines: string[], symbol: string): string {
  const items = lines.filter((l) => l.trim() !== "").map(parseItem);
  if (items.length === 0) return EMPTY;
  const row = (name: string, amount: number): string => `${name.padEnd(WIDTH)}${money(amount, symbol)}`;
  return [...items.map((i) => row(i.name, lineTotal(i))), row(TOTAL, total(items))].join("\n");
}
