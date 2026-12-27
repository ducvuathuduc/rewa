export interface Item { id: string; price: number; note?: string }
export class OutOfStockError extends Error {
  constructor(id: string) { super(`no more of ${id}`); this.name = "OutOfStockError"; }
}
/** A basket with a limit per item. */
export class Cart {
  private lines: { item: Item; count: number }[] = [];
  coupon: string | null = null;
  constructor(private readonly limit = 3) {}
  add(item: Item, count = 1): this {
    let line = this.lines.find((l) => l.item.id === item.id);
    if (line === undefined) this.lines.push((line = { item, count: 0 }));
    // The line stays in the basket, with the old count, when this is too many.
    if (line.count + count > this.limit) throw new OutOfStockError(item.id);
    line.count += count;
    return this;
  }
  remove(id: string): Item | undefined {
    const at = this.lines.findIndex((l) => l.item.id === id);
    return at < 0 ? undefined : this.lines.splice(at, 1)[0]!.item;
  }
  use(coupon: string): void { this.coupon = coupon || null; }
  get total(): number { return this.lines.reduce((sum, l) => sum + l.item.price * l.count, 0); }
  get count(): number { return this.lines.length; }
  list(): string[] { return this.lines.map((l) => `${l.item.id} x${l.count}`); }
}
