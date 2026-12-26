// One small library written in every language REWA supports. The copies behave
// the same on every input their types allow, so any of them can stand as the
// original and any other as its port (tests/kits/matrix.test.ts).

export interface Line {
  name: string;
  quantity: number;
  price: number;
}

export interface Range {
  start: number;
  end: number;
}

export function slug(title: string, max?: number): string {
  let out = "";
  for (const ch of title) {
    const c = ch >= "A" && ch <= "Z" ? ch.toLowerCase() : ch;
    if ((c >= "a" && c <= "z") || (c >= "0" && c <= "9")) out += c;
    else if (out !== "" && !out.endsWith("-")) out += "-";
  }
  if (max !== undefined && out.length > max) out = out.slice(0, Math.max(0, Math.floor(max)));
  return out.endsWith("-") ? out.slice(0, -1) : out;
}

export function median(values: number[]): number | undefined {
  const sorted = values.filter((v) => Number.isFinite(v)).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  if (sorted.length === 0) return undefined;
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

export function wordCount(text: string): Record<string, number> {
  const counts: Record<string, number> = Object.create(null);
  for (const word of text.split(" ")) if (word !== "") counts[word] = (counts[word] ?? 0) + 1;
  return counts;
}

export function parseRange(spec: string): Range {
  const m = /^([0-9]{1,9})-([0-9]{1,9})$/.exec(spec);
  if (m === null) throw new Error(`invalid range: ${spec}`);
  const start = Number(m[1]);
  const end = Number(m[2]);
  if (start > end) throw new RangeError(`range ends before it starts: ${start} > ${end}`);
  return { start, end };
}

export function total(lines: Line[], discount = 0): number {
  let sum = 0;
  for (const line of lines) sum += line.quantity * line.price;
  return sum - sum * discount;
}

export function chunk(items: string[], size: number): string[][] {
  if (!(size >= 1)) throw new RangeError("size must be at least 1");
  const step = Math.floor(size);
  const out: string[][] = [];
  for (let i = 0; i < items.length; i += step) out.push(items.slice(i, i + step));
  return out;
}

export function rotate(items: number[]): void {
  if (items.length > 0) items.push(items.shift()!);
}

export function initials(name: string | null): string | null {
  if (name === null) return null;
  return name.split(" ").filter((w) => w !== "").map((w) => [...w][0]).join("");
}

export function digitSum(n: bigint): bigint {
  let sum = 0n;
  for (const c of n.toString()) if (c !== "-") sum += BigInt(c);
  return sum;
}
