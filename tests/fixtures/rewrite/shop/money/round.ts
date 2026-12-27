/** Amounts are numbers with two digits after the point. */
export function cents(amount: number): number {
  return Math.round(amount * 100) / 100;
}

export function money(amount: number, symbol: string): string {
  const sign = amount < 0 ? "-" : "";
  return `${sign}${symbol}${Math.abs(cents(amount)).toFixed(2)}`;
}
