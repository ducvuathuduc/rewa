export type Count = () => number;

export function mid(options: Count = () => 0, n: number): number {
  return n + options();
}
