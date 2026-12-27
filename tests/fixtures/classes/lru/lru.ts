/** Keeps the `max` keys that were used last. */
export class LruCache {
  private items = new Map<string, number>();
  constructor(private readonly max: number) {
    if (!Number.isInteger(max) || max < 1) throw new RangeError("max must be a whole number of at least 1");
  }
  get(key: string): number | undefined {
    const value = this.items.get(key);
    if (value === undefined) return undefined;
    this.items.delete(key);
    this.items.set(key, value);
    return value;
  }
  set(key: string, value: number): void {
    this.items.delete(key);
    this.items.set(key, value);
    if (this.items.size > this.max) this.items.delete(this.items.keys().next().value!);
  }
  delete(key: string): boolean {
    return this.items.delete(key);
  }
  get size(): number {
    return this.items.size;
  }
  keys(): string[] {
    return [...this.items.keys()];
  }
}

