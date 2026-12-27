export function round(x: number): number {
  return Math.sign(x) * Math.round(Math.abs(x));
}
