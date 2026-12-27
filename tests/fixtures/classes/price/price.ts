/** An amount that checks what it is made of: hardly any made-up text makes one. */
export class Price {
  cents: number;
  currency: string;
  constructor(text: string) {
    const m = /^([A-Z]{3}) (\d{1,6})\.(\d\d)$/.exec(text);
    if (m === null) throw new RangeError(`not a price: ${text}`);
    this.currency = m[1]!;
    this.cents = Number(m[2]) * 100 + Number(m[3]);
  }
  get label(): string { return `${this.currency} ${Math.floor(this.cents / 100)}.${String(this.cents % 100).padStart(2, "0")}`; }
  /** Takes whole cents away. What is no number takes all of them, like 0. */
  take(cents: number): number {
    const part = Math.trunc(cents) || this.cents;
    if (part < 0 || part > this.cents) throw new RangeError(`only ${this.label} left`);
    this.cents -= part;
    return part;
  }
}
